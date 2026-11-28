use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

pub use crate::permissions::Permission;

/// A map of tool names to their resolved permission levels.
pub type PermissionsMap = HashMap<String, Permission>;

/// Backend policy guard for a single workspace.
///
/// `Policy` holds a canonical workspace root and exposes synchronous helpers
/// for scope validation and permission checks. It is intended to be used from
/// command handlers (both sync and async) to guarantee that backend operations
/// cannot escape the workspace or bypass the permission file.
#[derive(Debug, Clone)]
pub struct Policy {
    workspace_root: PathBuf,
}

impl Policy {
    /// Create a new policy for the given workspace root.
    ///
    /// The root is canonicalized so that scope checks are robust against
    /// symlinks and relative components in the root path itself.
    pub fn new(workspace_root: impl AsRef<Path>) -> Result<Self, String> {
        let root = workspace_root.as_ref();
        let canonical = root
            .canonicalize()
            .map_err(|e| format!("Invalid workspace root: {}", e))?;
        Ok(Self {
            workspace_root: canonical,
        })
    }

    /// Return the canonical workspace root.
    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    /// Verify that `path` resolves to a location inside the workspace root.
    ///
    /// The path does not need to exist on disk. Parent-directory traversal
    /// (`..`) and absolute paths outside the workspace are rejected. Existing
    /// targets and their nearest existing ancestors are canonicalized so symlinks
    /// cannot redirect an operation outside the workspace.
    pub fn require_scope(&self, path: &str) -> Result<PathBuf, String> {
        require_workspace_scope(path, &self.workspace_root)
    }

    /// Load the workspace's `.openllm/permissions.json` into a permission map.
    ///
    /// The workspace root itself is validated against the policy scope before
    /// reading. Any invalid permission values in the file are normalized to
    /// `Ask` so that a malformed file cannot silently widen access.
    pub fn load_permissions(&self) -> Result<PermissionsMap, String> {
        // Guard against a workspace-root argument that tries to escape scope.
        self.require_scope(
            self.workspace_root
                .to_str()
                .ok_or("Workspace root is not valid UTF-8")?,
        )?;

        let raw = crate::permissions::load_permissions(
            self.workspace_root
                .to_str()
                .ok_or("Workspace root is not valid UTF-8")?,
        )?;

        let mut map = PermissionsMap::new();
        for (tool, value) in raw {
            let permission = match value.as_str() {
                "allow" => Permission::Allow,
                "deny" => Permission::Deny,
                "ask" => Permission::Ask,
                // Unknown values default to Ask so we never implicitly allow.
                _ => Permission::Ask,
            };
            map.insert(tool, permission);
        }
        Ok(map)
    }

    /// Resolve the effective permission for `tool_name` for this workspace.
    ///
    /// Loads the permission file each time; command handlers that need to check
    /// many tools should call `load_permissions` once and use
    /// `check_tool_permission`.
    pub fn check_tool_permission(&self, tool_name: &str) -> Result<Permission, String> {
        let permissions = self.load_permissions()?;
        Ok(check_tool_permission(&permissions, tool_name))
    }
}

/// Validate that `path` resolves inside `workspace_root` without leaving it.
///
/// `workspace_root` must already be canonical. The check is purely logical and
/// does not require the target path to exist on disk.
///
/// Rejects:
/// - parent-directory traversal components (`..`)
/// - absolute paths outside the workspace root
/// - relative paths that would resolve outside the workspace root
pub fn require_workspace_scope(path: &str, workspace_root: &Path) -> Result<PathBuf, String> {
    let input = PathBuf::from(path);

    for component in input.components() {
        if component == Component::ParentDir {
            return Err("Path contains parent-directory traversal".to_string());
        }
    }

    let resolved = if input.is_absolute() {
        input
    } else {
        workspace_root.join(&input)
    };

    let normalized = normalize_path(&resolved);
    let resolved_target = canonicalize_existing_target(&strip_verbatim(&normalized))?;

    // Rust `canonicalize()` (used by `Policy::new`) returns an extended-length
    // `\\?\`-prefixed verbatim path on Windows, whereas callers typically pass
    // plain paths (e.g. `C:\Users\...`). Strip that prefix and normalize case
    // on Windows so the scope comparison is robust to either form. Without
    // this, valid in-workspace paths under e.g. OneDrive were wrongly rejected
    // as "outside workspace root".
    let root_norm = strip_verbatim(workspace_root);
    let normalized_norm = strip_verbatim(&resolved_target);
    // Compare by path components, not by string prefix. On Windows a
    // `push("")`-style trailing separator check is unreliable, and a prefix
    // such as `C:\work` must not accidentally accept `C:\workshop`.
    let root_parts: Vec<_> = root_norm.components().collect();
    let target_parts: Vec<_> = normalized_norm.components().collect();
    if target_parts.len() < root_parts.len()
        || !target_parts
            .iter()
            .zip(root_parts.iter())
            .all(|(target, root)| target == root)
    {
        return Err("Path is outside workspace root".to_string());
    }

    Ok(resolved_target)
}

/// Canonicalize an existing target, or the nearest existing ancestor when the
/// final path is new. `symlink_metadata` deliberately sees symlinks that point
/// at missing targets; those are rejected when canonicalization fails instead
/// of being treated as ordinary missing files.
fn canonicalize_existing_target(path: &Path) -> Result<PathBuf, String> {
    let mut current = path.to_path_buf();
    let mut missing = Vec::new();

    loop {
        match std::fs::symlink_metadata(&current) {
            Ok(_) => {
                let mut canonical = current
                    .canonicalize()
                    .map_err(|e| format!("Unable to resolve workspace path: {}", e))?;
                for component in missing.iter().rev() {
                    canonical.push(component);
                }
                return Ok(canonical);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if let Some(name) = current.file_name() {
                    missing.push(name.to_os_string());
                }
                if !current.pop() {
                    return Err("Unable to resolve workspace path".to_string());
                }
            }
            Err(error) => {
                return Err(format!("Unable to inspect workspace path: {}", error));
            }
        }
    }
}

/// Strip the Windows extended-length (`\\?\`) prefix and normalize case on
/// Windows, so paths canonicalized by Rust compare correctly against paths
/// supplied by callers (which usually lack the prefix).
fn strip_verbatim(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    let trimmed = s
        .strip_prefix(r"\\?\")
        .or_else(|| s.strip_prefix("//?/"))
        .unwrap_or(&s);
    let lower = if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed.to_string()
    };
    PathBuf::from(lower)
}

/// Normalize a path by removing `.` components and applying `..` components.
///
/// Parent-directory components should already be rejected at the policy layer,
/// but this handles any that remain defensively.
fn normalize_path(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => result.push(prefix.as_os_str()),
            Component::RootDir => result.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !result.pop() {
                    result.push("..");
                }
            }
            Component::Normal(name) => result.push(name),
        }
    }
    result
}

/// Application-wide workspace root state.
///
/// Holds the canonical workspace root that the frontend has opened. Commands
/// use it as the "allowed root" so that raw invocations cannot pass a
/// `workspace_root` outside the current workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceBinding {
    pub root: PathBuf,
    pub generation: u64,
}

#[derive(Debug, Default)]
struct WorkspaceSnapshot {
    root: Option<PathBuf>,
    generation: u64,
}

#[derive(Debug)]
pub struct WorkspaceState {
    snapshot: Mutex<WorkspaceSnapshot>,
    /// Every workspace-sensitive MCP command holds this lock from validation
    /// through discovery and invocation. Workspace transitions take it before
    /// tearing down native resources, preventing a root switch between checks.
    transition: Arc<tokio::sync::Mutex<()>>,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            snapshot: Mutex::new(WorkspaceSnapshot::default()),
            transition: Arc::new(tokio::sync::Mutex::new(())),
        }
    }
}

impl WorkspaceState {
    /// Create an empty workspace state.
    pub fn new() -> Self {
        Self::default()
    }

    /// Set the allowed workspace root.
    ///
    /// The path is canonicalized so scope checks are robust against symlinks
    /// and relative components.
    pub fn set(&self, root: impl AsRef<Path>) -> Result<(), String> {
        let canonical = root
            .as_ref()
            .canonicalize()
            .map_err(|e| format!("Invalid workspace root: {}", e))?;
        let mut guard = self.snapshot.lock().map_err(|e| e.to_string())?;
        if guard.root.as_ref() != Some(&canonical) {
            guard.generation = guard.generation.wrapping_add(1);
            guard.root = Some(canonical);
        }
        Ok(())
    }

    /// Return the canonical allowed workspace root, if configured.
    pub fn get(&self) -> Result<PathBuf, String> {
        let guard = self.snapshot.lock().map_err(|e| e.to_string())?;
        guard
            .root
            .as_ref()
            .cloned()
            .ok_or_else(|| "No workspace root configured".to_string())
    }

    /// Clear the active workspace pin. This is used when the frontend closes
    /// the current project so a later guarded IPC call cannot reuse its root.
    pub fn clear(&self) -> Result<(), String> {
        let mut guard = self.snapshot.lock().map_err(|e| e.to_string())?;
        if guard.root.take().is_some() {
            guard.generation = guard.generation.wrapping_add(1);
        }
        Ok(())
    }

    /// Serialize an MCP operation with workspace transitions. Callers must
    /// retain the guard until the native manager has completed its operation.
    pub async fn lock_transition(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.transition.lock().await
    }

    pub fn generation(&self) -> Result<u64, String> {
        Ok(self.snapshot.lock().map_err(|e| e.to_string())?.generation)
    }

    /// Resolve a caller-supplied workspace only after the frontend has pinned
    /// the active workspace. Sensitive IPC handlers must not trust the first
    /// caller to configure this state.
    pub fn require_workspace(&self, candidate: &str) -> Result<PathBuf, String> {
        let allowed_root = self.get()?;
        require_workspace_within_allowed(&allowed_root, candidate)
    }

    /// Resolve a caller-supplied workspace only when it is the exact active
    /// root. MCP authorization and invocation are root-scoped, not subtree-
    /// scoped, so a project child must not be accepted as a separate project.
    pub fn require_exact_workspace(&self, candidate: &str) -> Result<PathBuf, String> {
        Ok(self.require_exact_workspace_binding(candidate)?.root)
    }

    /// Capture the canonical root and its transition generation together. The
    /// binding is meaningful while the caller holds `lock_transition`.
    pub fn require_exact_workspace_binding(
        &self,
        candidate: &str,
    ) -> Result<WorkspaceBinding, String> {
        let guard = self.snapshot.lock().map_err(|e| e.to_string())?;
        let allowed_root = guard
            .root
            .as_ref()
            .cloned()
            .ok_or_else(|| "No workspace root configured".to_string())?;
        let candidate_root = Policy::new(candidate)?.workspace_root().to_path_buf();
        if candidate_root != allowed_root {
            return Err("Workspace must match the exact active workspace root".to_string());
        }
        Ok(WorkspaceBinding {
            root: allowed_root,
            generation: guard.generation,
        })
    }

    /// Verify that a previously captured workspace binding is still current.
    /// Callers normally hold `lock_transition` while doing this; the explicit
    /// check keeps a stale binding from being reused by native MCP work.
    pub fn ensure_binding(&self, binding: &WorkspaceBinding) -> Result<(), String> {
        let guard = self.snapshot.lock().map_err(|e| e.to_string())?;
        if guard.root.as_ref() == Some(&binding.root) && guard.generation == binding.generation {
            Ok(())
        } else {
            Err("Workspace changed during MCP operation".to_string())
        }
    }
}

/// Validate that `workspace_root` resolves inside `allowed_root`.
///
/// Both roots are canonicalized. Returns the canonical workspace root on
/// success. This is the guard used by mutating commands to ensure the
/// caller-supplied workspace is within the app's configured workspace.
pub fn require_workspace_within_allowed(
    allowed_root: &Path,
    workspace_root: &str,
) -> Result<PathBuf, String> {
    let allowed = Policy::new(allowed_root)?;
    allowed.require_scope(workspace_root)
}

/// Pin the backend's allowed workspace root.
///
/// Called by the frontend whenever the user opens or switches project, so that
/// backend scope guards (`require_workspace_within_allowed`) compare against
/// the root the user actually chose rather than adopting whatever root the
/// first guarded command happened to pass.
/// Resources owned by the previous root are revoked before the pin changes.
#[tauri::command]
pub async fn set_workspace_root(
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
    terminal_manager: tauri::State<'_, crate::terminal::TerminalManager>,
    process_manager: tauri::State<'_, crate::terminal::ProcessManager>,
    mcp_manager: tauri::State<'_, crate::mcp::McpManager>,
) -> Result<(), String> {
    let _transition = workspace_state.lock_transition().await;
    let next_root = Policy::new(&workspace_root)?.workspace_root().to_path_buf();
    let previous_root = workspace_state.get().ok();
    if previous_root.as_ref() != Some(&next_root) {
        mcp_manager.shutdown().await;
        if let Some(previous_root) = previous_root {
            crate::terminal::revoke_workspace_resources(
                &previous_root.to_string_lossy(),
                &terminal_manager,
                &process_manager,
            )?;
        }
    }
    workspace_state.set(next_root)
}

/// Clear the backend's active workspace pin when the user closes a project.
/// Resources owned by the current root are revoked before it is cleared.
#[tauri::command]
pub async fn clear_workspace_root(
    workspace_state: tauri::State<'_, WorkspaceState>,
    terminal_manager: tauri::State<'_, crate::terminal::TerminalManager>,
    process_manager: tauri::State<'_, crate::terminal::ProcessManager>,
    mcp_manager: tauri::State<'_, crate::mcp::McpManager>,
) -> Result<(), String> {
    let _transition = workspace_state.lock_transition().await;
    mcp_manager.shutdown().await;
    if let Ok(previous_root) = workspace_state.get() {
        crate::terminal::revoke_workspace_resources(
            &previous_root.to_string_lossy(),
            &terminal_manager,
            &process_manager,
        )?;
    }
    workspace_state.clear()
}

/// Return the effective permission for a tool given a loaded permission map.
///
/// If the tool is not present in the map, the workspace default is used.
pub fn check_tool_permission(permissions: &PermissionsMap, tool_name: &str) -> Permission {
    permissions.get(tool_name).cloned().unwrap_or_else(|| {
        let empty = HashMap::new();
        crate::permissions::effective_permission(tool_name, &empty)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backend_policy_scope_rejects_absolute_outside_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();

        let outside = tempfile::tempdir().unwrap();
        let outside_path = outside.path().join("escape.txt");

        let result = require_workspace_scope(outside_path.to_str().unwrap(), &root);
        assert!(
            result.is_err(),
            "expected absolute path outside workspace to be rejected"
        );
    }

    #[test]
    fn backend_policy_scope_resolves_relative_paths_safely() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();

        let result = require_workspace_scope("src/main.rs", &root).unwrap();
        assert_eq!(result, root.join("src").join("main.rs"));
    }

    #[test]
    fn backend_policy_scope_accepts_verbatim_prefixed_root() {
        // On Windows, Rust's canonicalize() yields an extended-length
        // `\\?\`-prefixed path, while callers pass plain paths. Scope checks
        // must tolerate the mismatch (regression: OneDrive workspaces were
        // wrongly rejected as "outside workspace root").
        let dir = tempfile::tempdir().unwrap();
        let canonical_root = dir.path().canonicalize().unwrap();
        // Windows canonicalize() already returns a `\\?\`-prefixed path; do
        // not add a second prefix or the test exercises an impossible input.
        let raw = canonical_root.to_string_lossy();
        let verbatim_root = if raw.starts_with(r"\\?\") {
            PathBuf::from(raw.to_string())
        } else {
            PathBuf::from(format!(r"\\?\{}", raw))
        };

        let result = require_workspace_scope("src/main.rs", &verbatim_root).unwrap();
        assert!(
            result.ends_with("src/main.rs"),
            "resolved path: {:?}",
            result
        );
    }

    #[test]
    fn backend_policy_scope_accepts_verbatim_prefixed_absolute_path() {
        let dir = tempfile::tempdir().unwrap();
        let canonical_root = dir.path().canonicalize().unwrap();
        let raw = canonical_root.to_string_lossy();
        let verbatim_root = if raw.starts_with(r"\\?\") {
            PathBuf::from(raw.to_string())
        } else {
            PathBuf::from(format!(r"\\?\{}", raw))
        };
        let abs_in = canonical_root.join("config").join("index.js");

        let result = require_workspace_scope(abs_in.to_str().unwrap(), &verbatim_root).unwrap();
        assert!(
            result.ends_with("config/index.js"),
            "resolved path: {:?}",
            result
        );
    }

    #[test]
    fn backend_policy_scope_rejects_parent_dir_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();

        let result = require_workspace_scope("../escape.txt", &root);
        assert!(
            result.is_err(),
            "expected parent-directory traversal to be rejected"
        );
    }

    #[test]
    fn backend_policy_scope_allows_absolute_inside_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let inside = root.join("nested").join("file.txt");

        let result = require_workspace_scope(inside.to_str().unwrap(), &root).unwrap();
        assert_eq!(result, inside);
    }

    #[test]
    fn backend_policy_scope_rejects_similar_named_sibling() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        // A path that shares a prefix with the root must still be rejected.
        let sibling = format!("{}-sibling/file.txt", root.to_str().unwrap());

        let result = require_workspace_scope(&sibling, &root);
        assert!(
            result.is_err(),
            "expected sibling directory with matching prefix to be rejected"
        );
    }

    #[cfg(unix)]
    #[test]
    fn backend_policy_scope_rejects_symlink_escape_for_existing_and_new_paths() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "secret").unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();

        let policy = Policy::new(root.path()).unwrap();
        assert!(policy.require_scope("link/secret.txt").is_err());
        assert!(policy.require_scope("link/new.txt").is_err());
    }

    #[test]
    fn backend_policy_permission_helper_returns_allow_ask_deny() {
        let mut permissions = PermissionsMap::new();
        permissions.insert("read_file".to_string(), Permission::Allow);
        permissions.insert("delete_path".to_string(), Permission::Deny);
        // run_command is intentionally omitted so the default applies.

        assert_eq!(
            check_tool_permission(&permissions, "read_file"),
            Permission::Allow
        );
        assert_eq!(
            check_tool_permission(&permissions, "delete_path"),
            Permission::Deny
        );
        assert_eq!(
            check_tool_permission(&permissions, "run_command"),
            Permission::Ask
        );
    }

    #[test]
    fn backend_policy_loads_permissions_from_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let openllm = root.join(".openllm");
        std::fs::create_dir_all(&openllm).unwrap();

        let content = r#"{
            "version": 1,
            "tools": {
                "read_file": "allow",
                "delete_path": "deny",
                "run_command": "ask"
            }
        }"#;
        std::fs::write(openllm.join("permissions.json"), content).unwrap();

        let policy = Policy::new(&root).unwrap();
        let permissions = policy.load_permissions().unwrap();

        assert_eq!(permissions.get("read_file"), Some(&Permission::Allow));
        assert_eq!(permissions.get("delete_path"), Some(&Permission::Deny));
        assert_eq!(permissions.get("run_command"), Some(&Permission::Ask));
    }

    #[test]
    fn backend_policy_load_permissions_normalizes_invalid_values() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let openllm = root.join(".openllm");
        std::fs::create_dir_all(&openllm).unwrap();

        let content = r#"{
            "version": 1,
            "tools": {
                "read_file": "unknown_value"
            }
        }"#;
        std::fs::write(openllm.join("permissions.json"), content).unwrap();

        let policy = Policy::new(&root).unwrap();
        let permissions = policy.load_permissions().unwrap();

        assert_eq!(permissions.get("read_file"), Some(&Permission::Ask));
    }

    #[test]
    fn backend_policy_check_tool_permission_uses_file_and_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let openllm = root.join(".openllm");
        std::fs::create_dir_all(&openllm).unwrap();

        let content = r#"{
            "version": 1,
            "tools": {
                "read_file": "deny"
            }
        }"#;
        std::fs::write(openllm.join("permissions.json"), content).unwrap();

        let policy = Policy::new(&root).unwrap();

        assert_eq!(
            policy.check_tool_permission("read_file").unwrap(),
            Permission::Deny
        );
        assert_eq!(
            policy.check_tool_permission("run_command").unwrap(),
            Permission::Ask
        );
    }

    #[test]
    fn workspace_state_requires_explicit_configuration_and_blocks_other_workspace() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let first_root = first.path().canonicalize().unwrap();
        let second_root = second.path().canonicalize().unwrap();
        let state = WorkspaceState::new();

        assert!(state
            .require_workspace(first_root.to_str().unwrap())
            .is_err());
        state.set(&first_root).unwrap();
        assert_eq!(state.get().unwrap(), first_root);

        // A later caller cannot replace the pinned root by choosing another
        // path; command handlers reject that second path against this root.
        assert!(state
            .require_workspace(second_root.to_str().unwrap())
            .is_err());
    }

    #[test]
    fn workspace_state_requires_the_exact_root_for_mcp_scope() {
        let workspace = tempfile::tempdir().unwrap();
        let second_workspace = tempfile::tempdir().unwrap();
        let child = workspace.path().join("project");
        std::fs::create_dir(&child).unwrap();
        let root = workspace.path().canonicalize().unwrap();
        let second_root = second_workspace.path().canonicalize().unwrap();
        let state = WorkspaceState::new();
        state.set(&root).unwrap();

        let binding = state
            .require_exact_workspace_binding(root.to_str().unwrap())
            .unwrap();
        assert_eq!(binding.root, root);
        assert_eq!(binding.generation, state.generation().unwrap());
        state.ensure_binding(&binding).unwrap();
        assert_eq!(
            state
                .require_exact_workspace(root.to_str().unwrap())
                .unwrap(),
            root
        );
        assert!(state
            .require_exact_workspace(child.to_str().unwrap())
            .is_err());

        state.set(&second_root).unwrap();
        assert!(state.ensure_binding(&binding).is_err());
        assert!(state.generation().unwrap() > binding.generation);
    }
}
