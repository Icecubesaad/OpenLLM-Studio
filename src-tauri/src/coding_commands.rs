use crate::audit_logger::{log_audit_event_at_path, AuditSeverity};
use crate::policy::{Policy, WorkspaceState};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt};

// ─── Agent semantic search tool ───
use crate::semantic_search::{semantic_search_command, SemanticSearchResult};

/// OpenAI-compatible function schema for the `semantic_search` agent tool.
pub const SEMANTIC_SEARCH_TOOL_SCHEMA: &str = r#"{
  "type": "function",
  "function": {
    "name": "semantic_search",
    "description": "Search the codebase with a natural language query. Returns the most semantically similar code chunks across indexed files. Use this when the user asks about concepts, behavior, or intent rather than an exact string match.",
    "parameters": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "Natural language search query describing the code or concept you are looking for."
        },
        "limit": {
          "type": "integer",
          "description": "Maximum number of chunks to return (default 10, max 50).",
          "minimum": 1,
          "maximum": 50
        },
        "workspace_path": {
          "type": "string",
          "description": "Absolute path to the workspace to search. Defaults to the active workspace if omitted."
        },
        "model_path": {
          "type": "string",
          "description": "Optional absolute path to a local GGUF embedding model. If omitted, the configured embedding model is used."
        }
      },
      "required": ["query"]
    }
  }
}"#;

/// Registry of agent-callable tools exposed by this module.
pub fn agent_tool_schemas() -> Vec<serde_json::Value> {
    vec![
        serde_json::from_str(SEMANTIC_SEARCH_TOOL_SCHEMA).unwrap_or_else(|_| serde_json::json!({})),
    ]
}

/// Returns true if the workspace has been indexed for semantic search.
fn is_workspace_indexed(db_path: &std::path::Path, workspace_path: &str) -> Result<bool, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    crate::semantic_search::ensure_search_tables(&conn)
        .map_err(|e| format!("Schema error: {e}"))?;
    let indexed: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM semantic_search_config WHERE workspace_path = ?1 AND last_indexed_at IS NOT NULL LIMIT 1",
            rusqlite::params![workspace_path],
            |row| row.get(0),
        )
        .ok();
    Ok(indexed.is_some())
}

/// Resolve the embedding model path used by the semantic search tool.
/// Falls back to searching known directories for a local embedding GGUF.
fn resolve_embedding_model_path(
    db_path: &std::path::Path,
    model_path_override: Option<String>,
) -> Result<String, String> {
    if let Some(path) = model_path_override {
        if std::path::Path::new(&path).exists() {
            return Ok(path);
        }
        return Err(format!("Provided embedding model path does not exist: {path}"));
    }

    // Try the configured model download path first.
    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(conn) = Connection::open(db_path) {
        if let Ok(settings) = crate::db::get_optimization_settings(&conn) {
            if let Some(download_path) = settings.model_download_path {
                search_dirs.push(PathBuf::from(download_path));
            }
        }
    }

    // Fall back to the default app models directory.
    if let Some(app_data) = dirs::data_dir() {
        search_dirs.push(app_data.join("com.openllm.app").join("models"));
        search_dirs.push(app_data.join("openllm").join("models"));
    }

    // Known embedding model filename patterns (local GGUF).
    let known_patterns: &[&str] = &[
        "nomic-embed-text",
        "bge-small-en",
        "bge-base-en",
        "gte-small",
        "e5-small",
        "all-MiniLM",
    ];

    for dir in &search_dirs {
        if !dir.is_dir() {
            continue;
        }
        let entries = std::fs::read_dir(dir)
            .map_err(|e| format!("Failed to read model directory {}: {e}", dir.display()))?;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(".gguf") && known_patterns.iter().any(|p| name.contains(p)) {
                return Ok(entry.path().to_string_lossy().to_string());
            }
        }
    }

    Err("No local embedding model found. Configure a model path or index the workspace first.".to_string())
}

/// Agent tool handler for semantic search.
#[tauri::command]
pub async fn tool_semantic_search(
    _app_handle: tauri::AppHandle,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    query: String,
    limit: Option<usize>,
    workspace_path: Option<String>,
    model_path: Option<String>,
) -> Result<serde_json::Value, String> {
    // Gate by license: Pro/Team/Enterprise only.
    license_manager.require_feature(crate::license_manager::Feature::SemanticSearch)?;

    let resolved_workspace = workspace_path
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| std::env::current_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_default());

    if resolved_workspace.is_empty() {
        return Err("No workspace path provided and unable to determine current directory.".to_string());
    }

    // Gate by index status.
    if !is_workspace_indexed(db_path.as_path(), &resolved_workspace)? {
        return Err(format!(
            "Workspace {} has not been indexed for semantic search. Run index_workspace first.",
            resolved_workspace
        ));
    }

    let resolved_limit = limit.unwrap_or(10).clamp(1, 50);
    let resolved_model = resolve_embedding_model_path(db_path.as_path(), model_path)?;

    let results: Vec<SemanticSearchResult> = semantic_search_command(
        license_manager,
        db_path.as_path().to_string_lossy().to_string(),
        resolved_workspace.clone(),
        query.clone(),
        resolved_limit,
        resolved_model,
    )
    .await?;

    let result_count = results.len();
    let payload = serde_json::json!({
        "results": results,
    });

    // Identity-bound receipt for the tool call. The actor comes from the RBAC
    // resolver (signed licence on governed installs), never from a renderer
    // argument. This command has no server-side session/conversation context,
    // so those fields stay unset; the generated correlation id ties the call
    // to any later receipts emitted for the same tool invocation.
    let correlation_id = uuid::Uuid::new_v4().to_string();
    let audit_details = serde_json::json!({
        "tool": "semantic_search",
        "query": query,
        "result_count": result_count,
        "workspace_path": resolved_workspace,
        "correlation_id": correlation_id,
        "identity_omitted": ["session_id", "conversation_id"],
    })
    .to_string();
    if let Ok(conn) = Connection::open(db_path.as_path()) {
        let claim = crate::team_host::rbac::resolve_authoritative_claim(&conn);
        let actor = (!claim.trim().is_empty()).then_some(claim);
        let _ = crate::audit_logger::log_receipt(
            &conn,
            "agent_tool_call",
            AuditSeverity::Info,
            actor.as_deref(),
            None,
            None,
            Some(&correlation_id),
            Some("semantic_search"),
            Some("completed"),
            &audit_details,
        );
    }

    Ok(payload)
}


#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Cached canonicalized workspace root. The cache is keyed by the requested
/// workspace so tests and multi-window use cannot validate one workspace using
/// a root belonging to another.
static CACHED_ROOT: Mutex<Option<(PathBuf, PathBuf)>> = Mutex::new(None);

/// Set the cached canonicalized workspace root. Called when the workspace is
/// opened or changed. After this, validate_path uses the cached root instead
/// of re-canonicalizing on every call.
pub fn set_cached_workspace_root(root: &Path) {
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut cache = CACHED_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    *cache = Some((canonical.clone(), canonical));
}

/// Get the cached canonicalized workspace root, or canonicalize the given
/// root if no cache is set yet (first-call fallback).
fn get_cached_root(workspace_root: &str) -> PathBuf {
    let requested = PathBuf::from(workspace_root)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(workspace_root));
    let cache = CACHED_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((ref cached_key, ref cached_root)) = *cache {
        #[cfg(target_os = "windows")]
        let matches = cached_key
            .to_string_lossy()
            .eq_ignore_ascii_case(&requested.to_string_lossy());
        #[cfg(not(target_os = "windows"))]
        let matches = cached_key == &requested;
        if matches {
            return cached_root.clone();
        }
    }
    drop(cache);
    let mut cache = CACHED_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    *cache = Some((requested.clone(), requested.clone()));
    requested
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    #[serde(rename = "type")]
    pub node_type: String, // "file" or "directory"
    pub children: Option<Vec<FileNode>>,
}

/// Validate that a path is within the allowed workspace root.
/// The file/dir must already exist on disk (uses canonicalize).
/// Rejects parent-directory traversal (`..`), rejects absolute paths outside
/// the workspace, and follows symlinks to detect escapes.
fn validate_path(path: &str, workspace_root: &str) -> Result<PathBuf, String> {
    let root = get_cached_root(workspace_root);

    let input = PathBuf::from(path);

    // Reject any parent-directory traversal components.
    for component in input.components() {
        if component == Component::ParentDir {
            return Err("Path contains parent-directory traversal".to_string());
        }
    }

    // Allow absolute paths only when they resolve inside the workspace;
    // workspace-relative paths are joined with the root.
    let resolved = if input.is_absolute() {
        input
    } else {
        root.join(&input)
    };

    // Canonicalize when possible (follows symlinks, detects escapes). When the
    // target does not exist yet (common for reads of not-yet-created files, or
    // relative filenames in a freshly opened workspace), fall back to a
    // string-prefix scope check so the read is still permitted instead of
    // being wrongly rejected as "outside workspace root".
    let canonical = match resolved.canonicalize() {
        Ok(c) => c,
        Err(_) => {
            // Strip the Windows extended-length prefix (\\?\) from both sides so
            // a plain joined path (e.g. \\?\C:\ws\sub\file) compares correctly
            // against the canonicalized (\\?\C:\ws) root. Without this, valid
            // in-workspace paths that don't exist yet were wrongly rejected
            // under OneDrive / long-path Windows, surfacing as the intermittent
            // "Path is outside workspace root" error on first memory read and on
            // chat context reads.
            let strip_prefix = |p: &std::path::Path| -> PathBuf {
                let s = p.to_string_lossy();
                let stripped = s
                    .strip_prefix(r"\\?\")
                    .or_else(|| s.strip_prefix("//?/"))
                    .unwrap_or(&s);
                PathBuf::from(stripped)
            };
            let root_plain = strip_prefix(&root);
            let resolved_plain = strip_prefix(&resolved);
            let mut root_with_sep = root_plain.clone();
            root_with_sep.push("");
            // Windows paths are case-insensitive. POSIX paths are not: do not
            // fold case here or `/work/Foo` could authorize `/work/foo`.
            let starts_inside = {
                #[cfg(target_os = "windows")]
                {
                    let root_norm = root_with_sep.to_string_lossy().to_lowercase();
                    let resolved_norm = resolved_plain.to_string_lossy().to_lowercase();
                    resolved_plain == root_plain || resolved_norm.starts_with(&root_norm)
                }
                #[cfg(not(target_os = "windows"))]
                {
                    resolved_plain == root_plain || resolved_plain.starts_with(&root_with_sep)
                }
            };
            if !starts_inside {
                return Err("Path is outside workspace root".to_string());
            }
            resolved
        }
    };

    // Use a strict prefix check (root followed by a separator) so that a
    // workspace root of `/foo/bar` is not considered a parent of `/foo/bar-baz`.
    let mut root_with_sep = root.clone();
    root_with_sep.push("");
    let inside = {
        #[cfg(target_os = "windows")]
        {
            let root_norm = root_with_sep.to_string_lossy().to_lowercase();
            let canonical_norm = canonical.to_string_lossy().to_lowercase();
            canonical == root || canonical_norm.starts_with(&root_norm)
        }
        #[cfg(not(target_os = "windows"))]
        {
            canonical == root || canonical.starts_with(&root_with_sep)
        }
    };
    if !inside {
        return Err("Path is outside workspace root".to_string());
    }

    Ok(canonical)
}

/// Validate a path for writing — the file does NOT need to exist yet.
/// We canonicalize the nearest existing ancestor directory and verify
/// the final resolved path stays inside the workspace root.
/// Rejects parent-directory traversal (`..`), rejects absolute paths outside
/// the workspace, and catches symlink escapes in the ancestor chain.
fn validate_path_for_write(path: &str, workspace_root: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;

    let input = PathBuf::from(path);

    // Reject any parent-directory traversal components.
    for component in input.components() {
        if component == Component::ParentDir {
            return Err("Path contains parent-directory traversal".to_string());
        }
    }

    // Allow absolute paths only when they resolve inside the workspace;
    // workspace-relative paths are joined with the root.
    let resolved = if input.is_absolute() {
        input
    } else {
        root.join(&input)
    };

    // `exists()` follows links and returns false for dangling links. Inspect
    // every component with symlink_metadata so writes cannot follow an escape
    // between validation and the filesystem call.
    ensure_no_symlink_ancestors(&resolved, &root)?;

    // If the file already exists, canonicalize directly.
    if std::fs::symlink_metadata(&resolved).is_ok() {
        let canonical = resolved
            .canonicalize()
            .map_err(|e| format!("Invalid path: {}", e))?;
        let mut root_with_sep = root.clone();
        root_with_sep.push("");
        if canonical != root && !canonical.starts_with(&root_with_sep) {
            return Err("Path is outside workspace root".to_string());
        }
        return Ok(canonical);
    }

    // File doesn't exist yet — find the nearest existing ancestor and
    // resolve the remaining components against it.
    let mut ancestor = resolved.clone();
    let mut trailing: Vec<std::ffi::OsString> = Vec::new();

    loop {
        if std::fs::symlink_metadata(&ancestor).is_ok() {
            break;
        }
        match ancestor.file_name() {
            Some(component) => {
                trailing.push(component.to_os_string());
                ancestor = ancestor
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or_else(|| PathBuf::from("."));
            }
            None => {
                return Err(format!(
                    "Cannot resolve path: no existing ancestor for {}",
                    resolved.display()
                ));
            }
        }
    }

    let mut canonical = ancestor
        .canonicalize()
        .map_err(|e| format!("Invalid ancestor path: {}", e))?;

    // Verify the ancestor is still inside the workspace to catch symlink
    // escapes (e.g. a symlink inside the workspace pointing outside it).
    let mut root_with_sep = root.clone();
    root_with_sep.push("");
    if canonical != root && !canonical.starts_with(&root_with_sep) {
        return Err("Path is outside workspace root".to_string());
    }

    // Re-append the trailing components (they don't exist yet but are safe).
    for component in trailing.into_iter().rev() {
        canonical.push(component);
    }

    if canonical != root && !canonical.starts_with(&root_with_sep) {
        return Err("Path is outside workspace root".to_string());
    }

    Ok(canonical)
}

/// Reject symlink components for write destinations, including dangling links.
/// Existing file writes are therefore replace-safe only for ordinary files;
/// link targets are never followed by an agent mutation.
fn ensure_no_symlink_ancestors(path: &Path, root: &Path) -> Result<(), String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "Path is outside workspace root".to_string())?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        if let Component::Normal(name) = component {
            current.push(name);
            match std::fs::symlink_metadata(&current) {
                Ok(metadata) if metadata.file_type().is_symlink() => {
                    return Err(format!(
                        "Symlink path components are not allowed: {}",
                        current.display()
                    ));
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(format!("Unable to inspect path: {}", error)),
            }
        }
    }
    Ok(())
}

/// Backend policy guard: verify that `path` resolves inside `workspace_root`.
///
/// This is the first line of defense for Tauri commands that operate on the
/// workspace. It does not require the target path to exist on disk, so it can
/// guard write operations before any filesystem access.
fn require_workspace_scope(workspace_root: &str, path: &str) -> Result<PathBuf, String> {
    Policy::new(workspace_root)?.require_scope(path)
}

/// Reject workspace-root arguments that contain parent-directory traversal.
///
/// Git commands use the workspace root as the child-process CWD. We require the
/// argument to be a "plain" path so that `current_dir` cannot be tricked into an
/// ancestor directory by a raw `..` component.
fn reject_parent_dir_in_root(workspace_root: &str) -> Result<(), String> {
    for component in Path::new(workspace_root).components() {
        if component == Component::ParentDir {
            return Err("Workspace root contains parent-directory traversal".to_string());
        }
    }
    Ok(())
}

/// Open a folder dialog and return the selected path
#[tauri::command]
pub async fn open_folder_dialog(app_handle: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let folder_path = app_handle
        .dialog()
        .file()
        .set_title("Open Folder")
        .blocking_pick_folder()
        .map(|p| p.to_string());

    Ok(folder_path)
}

/// Open a file dialog and return the selected path (used by the agentic
/// tab "Add context" action to pin files into the agent's prompt context).
#[tauri::command]
pub async fn open_file_dialog(app_handle: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let file_path = app_handle
        .dialog()
        .file()
        .set_title("Add file to context")
        .blocking_pick_file()
        .map(|p| p.to_string());

    Ok(file_path)
}

/// Read a file's contents as text
#[tauri::command]
pub async fn read_workspace_file(
    app_handle: tauri::AppHandle,
    path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    read_workspace_file_inner(app_handle, path, root.to_string_lossy().into_owned()).await
}

async fn read_workspace_file_inner(
    app_handle: tauri::AppHandle,
    path: String,
    workspace_root: String,
) -> Result<String, String> {
    let validated = validate_path(&path, &workspace_root)?;

    if !validated.is_file() {
        return Err(format!("Path is not a file: {}", validated.display()));
    }

    // SEC: sandbox scope check on the resolved (post-symlink) path. The
    // workspace pin and sandbox state are installed together before agent file
    // operations are exposed.
    let _ = crate::sandbox::validate_path(&validated, false)?;

    let result = tokio::fs::read_to_string(&validated)
        .await
        .map_err(|e| format!("Failed to read file: {}", e))?;

    log_file_access(&app_handle, &path, "read", None);

    Ok(result)
}

/// Write content to a file (file may or may not exist yet)
#[tauri::command]
pub async fn write_workspace_file(
    path: String,
    content: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    write_workspace_file_inner(path, content, root.to_string_lossy().into_owned()).await
}

async fn write_workspace_file_inner(
    path: String,
    content: String,
    workspace_root: String,
) -> Result<(), String> {
    let validated = validate_path_for_write(&path, &workspace_root)?;

    // Ensure parent directory exists
    if let Some(parent) = validated.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create directory: {}", e))?;
    }

    // SEC: sandbox write-scope check on the resolved path.
    let _ = crate::sandbox::validate_path(&validated, true)?;

    tokio::fs::write(&validated, &content)
        .await
        .map_err(|e| format!("Failed to write file: {}", e))?;

    Ok(())
}

/// List files and directories at a given path
#[tauri::command]
pub async fn list_workspace_files(
    dir: String,
    workspace_root: String,
    include_hidden: Option<bool>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<FileNode>, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    crate::sandbox::validate_path(&root, false)?;
    list_workspace_files_inner(dir, root.to_string_lossy().into_owned(), include_hidden).await
}

async fn list_workspace_files_inner(
    dir: String,
    workspace_root: String,
    include_hidden: Option<bool>,
) -> Result<Vec<FileNode>, String> {
    let validated = validate_path(&dir, &workspace_root)?;

    if !validated.is_dir() {
        return Err(format!("Path is not a directory: {}", validated.display()));
    }

    let mut entries = tokio::fs::read_dir(&validated)
        .await
        .map_err(|e| format!("Failed to read directory: {}", e))?;

    let mut nodes = Vec::new();

    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("Failed to read entry: {}", e))?
    {
        let name = entry.file_name().to_string_lossy().to_string();

        // The normal explorer hides dotfiles; reset snapshots opt in so a
        // rollback can restore every descendant of an agent-owned directory.
        if !include_hidden.unwrap_or(false) && name.starts_with('.') {
            continue;
        }

        let path_str = entry.path().to_string_lossy().to_string();
        let file_type = entry
            .file_type()
            .await
            .map_err(|e| format!("Failed to get file type: {}", e))?;

        if file_type.is_dir() {
            nodes.push(FileNode {
                name,
                path: path_str,
                node_type: "directory".to_string(),
                children: None, // Lazy-loaded on expand
            });
        } else if file_type.is_file() {
            nodes.push(FileNode {
                name,
                path: path_str,
                node_type: "file".to_string(),
                children: None,
            });
        }
    }

    // Sort: directories first, then files, alphabetically
    nodes.sort_by(|a, b| match (a.node_type.as_str(), b.node_type.as_str()) {
        ("directory", "file") => std::cmp::Ordering::Less,
        ("file", "directory") => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(nodes)
}

/// Apply a search/replace diff to a file with fuzzy matching
#[tauri::command]
pub async fn apply_diff(
    app_handle: tauri::AppHandle,
    path: String,
    search: String,
    replace: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    apply_diff_inner(
        app_handle,
        path,
        search,
        replace,
        root.to_string_lossy().into_owned(),
    )
    .await
}

async fn apply_diff_inner(
    app_handle: tauri::AppHandle,
    path: String,
    search: String,
    replace: String,
    workspace_root: String,
) -> Result<String, String> {
    let validated = validate_path(&path, &workspace_root)?;

    if !validated.is_file() {
        return Err(format!("Path is not a file: {}", validated.display()));
    }

    let original = tokio::fs::read_to_string(&validated)
        .await
        .map_err(|e| format!("Failed to read file: {}", e))?;

    let new_content = apply_fuzzy_edit(&original, &search, &replace)?;

    // SEC: sandbox write-scope check — apply_diff writes to disk.
    let _ = crate::sandbox::validate_path(&validated, true)?;

    tokio::fs::write(&validated, &new_content)
        .await
        .map_err(|e| format!("Failed to write file: {}", e))?;

    log_file_access(&app_handle, &path, "apply_diff", Some(replace.len()));

    Ok(new_content)
}

/// Create a directory (and any parent directories) within the workspace
#[tauri::command]
pub async fn create_workspace_directory(
    path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    create_workspace_directory_inner(path, root.to_string_lossy().into_owned()).await
}

async fn create_workspace_directory_inner(
    path: String,
    workspace_root: String,
) -> Result<(), String> {
    let validated = validate_path_for_write(&path, &workspace_root)?;

    // SEC: sandbox write-scope check.
    let _ = crate::sandbox::validate_path(&validated, true)?;

    tokio::fs::create_dir_all(&validated)
        .await
        .map_err(|e| format!("Failed to create directory: {}", e))
}

/// Delete a file or directory within the workspace
#[tauri::command]
pub async fn delete_workspace_path(
    path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    delete_workspace_path_inner(path, root.to_string_lossy().into_owned()).await
}

async fn delete_workspace_path_inner(path: String, workspace_root: String) -> Result<(), String> {
    let validated = validate_path(&path, &workspace_root)?;

    // Safety: refuse to delete the workspace root itself
    let root = PathBuf::from(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;
    if validated == root {
        return Err("Cannot delete the workspace root directory".to_string());
    }

    // SEC: sandbox write-scope check on the resolved path.
    let _ = crate::sandbox::validate_path(&validated, true)?;

    if validated.is_dir() {
        tokio::fs::remove_dir_all(&validated)
            .await
            .map_err(|e| format!("Failed to delete directory: {}", e))?;
    } else if validated.is_file() {
        tokio::fs::remove_file(&validated)
            .await
            .map_err(|e| format!("Failed to delete file: {}", e))?;
    } else {
        return Err(format!("Path does not exist: {}", validated.display()));
    }

    Ok(())
}

/// Rename or move a file/directory within the workspace
#[tauri::command]
pub async fn rename_workspace_path(
    old_path: String,
    new_path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    rename_workspace_path_inner(old_path, new_path, root.to_string_lossy().into_owned()).await
}

async fn rename_workspace_path_inner(
    old_path: String,
    new_path: String,
    workspace_root: String,
) -> Result<(), String> {
    let validated_old = validate_path(&old_path, &workspace_root)?;
    let validated_new = validate_path_for_write(&new_path, &workspace_root)?;

    // SEC: sandbox scope checks — both ends must be inside the sandbox root.
    let _ = crate::sandbox::validate_path(&validated_old, true)?;
    let _ = crate::sandbox::validate_path(&validated_new, true)?;

    // Ensure the new path's parent directory exists
    if let Some(parent) = validated_new.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create parent directory: {}", e))?;
    }

    tokio::fs::rename(&validated_old, &validated_new)
        .await
        .map_err(|e| format!("Failed to rename: {}", e))?;

    Ok(())
}

/// Duplicate a file or directory within the workspace.
/// The new path must not already exist.
#[tauri::command]
pub async fn duplicate_workspace_path(
    path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    duplicate_workspace_path_inner(path, root.to_string_lossy().into_owned()).await
}

async fn duplicate_workspace_path_inner(
    path: String,
    workspace_root: String,
) -> Result<String, String> {
    let validated = validate_path(&path, &workspace_root)?;
    let root = PathBuf::from(&workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;
    if validated == root {
        return Err("Cannot duplicate the workspace root directory".to_string());
    }

    let mut counter = 1;
    let duplicate_path = loop {
        let new_path = if validated.is_file() {
            let parent = validated.parent().unwrap_or_else(|| Path::new(""));
            let stem = validated
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("copy");
            let ext = validated.extension().and_then(|s| s.to_str()).unwrap_or("");
            let suffix = if counter == 1 {
                "-copy".to_string()
            } else {
                format!("-copy{}", counter)
            };
            let new_name = if ext.is_empty() {
                format!("{}{}", stem, suffix)
            } else {
                format!("{}{}.{}", stem, suffix, ext)
            };
            parent.join(new_name)
        } else {
            let parent = validated.parent().unwrap_or_else(|| Path::new(""));
            let name = validated
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("copy");
            let suffix = if counter == 1 {
                "-copy".to_string()
            } else {
                format!("-copy{}", counter)
            };
            parent.join(format!("{}{}", name, suffix))
        };

        if std::fs::symlink_metadata(&new_path).is_err() {
            break new_path;
        }
        counter += 1;
        if counter > 99 {
            return Err("Could not find a unique copy name".to_string());
        }
    };

    // SEC: sandbox scope checks — both source and destination must be inside
    // the sandbox root (the destination derives from the validated source, so
    // this is consistency with the other workspace mutators).
    let _ = crate::sandbox::validate_path(&validated, true)?;
    let validated_duplicate =
        validate_path_for_write(&duplicate_path.to_string_lossy(), &workspace_root)?;
    let _ = crate::sandbox::validate_path(&validated_duplicate, true)?;

    if validated.is_file() {
        tokio::fs::copy(&validated, &validated_duplicate)
            .await
            .map_err(|e| format!("Failed to duplicate file: {}", e))?;
    } else if validated.is_dir() {
        copy_dir(&validated, &validated_duplicate).await?;
    } else {
        return Err("Path is not a file or directory".to_string());
    }

    Ok(validated_duplicate.to_string_lossy().to_string())
}

async fn copy_dir(src: &Path, dst: &Path) -> Result<(), String> {
    tokio::fs::create_dir_all(dst)
        .await
        .map_err(|e| format!("Failed to create duplicate directory: {}", e))?;
    let mut entries = tokio::fs::read_dir(src)
        .await
        .map_err(|e| format!("Failed to read directory: {}", e))?;
    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(e)) => e,
            Ok(None) => break,
            Err(e) => return Err(format!("Failed to read directory entry: {}", e)),
        };
        let file_type = entry.file_type().await.map_err(|e| e.to_string())?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if file_type.is_symlink() {
            return Err(format!(
                "Refusing to copy symlink entry: {}",
                src_path.display()
            ));
        } else if file_type.is_dir() {
            Box::pin(copy_dir(&src_path, &dst_path)).await?;
        } else {
            tokio::fs::copy(&src_path, &dst_path)
                .await
                .map_err(|e| format!("Failed to copy file: {}", e))?;
        }
    }
    Ok(())
}

/// Best-effort cloud context window for ChatOptions.num_ctx.
/// Providers enforce their own limits; this only avoids undersizing metadata
/// for large-window models (e.g. gpt-5 at 400k).
fn cloud_context_window(model_name: &str) -> i32 {
    let m = model_name.to_ascii_lowercase();
    if m.contains("gpt-5") || m.contains("o3") || m.contains("o4") {
        return 400_000;
    }
    if m.contains("claude-sonnet-4") || m.contains("claude-opus-4") || m.contains("1m") {
        return 1_000_000;
    }
    if m.contains("gpt-4.1") || m.contains("gemini") {
        return 1_000_000;
    }
    if m.contains("gpt-4o") || m.contains("claude") {
        return 200_000;
    }
    200_000
}

/// BE-02: one toast per process so a flaky DB doesn't spam the UI every step.
fn emit_settings_load_warning_once(app_handle: &tauri::AppHandle, detail: &str) {
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::Emitter;
    static EMITTED: AtomicBool = AtomicBool::new(false);
    if EMITTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let msg = format!(
        "Optimization settings could not be loaded (using defaults): {}",
        detail
    );
    let _ = app_handle.emit("settings-load-warning", msg);
}

/// Chat with the coding agent (no DB required, larger context window)
#[tauri::command]
pub async fn coding_agent_chat(
    app_handle: tauri::AppHandle,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    model_name: String,
    messages: Vec<crate::models::ChatMessage>,
    tools: Option<serde_json::Value>,
    api_key: Option<String>,
    provider: Option<String>,
    _force_grammar: Option<bool>,
    stream_id: Option<String>,
    request_id: Option<String>,
) -> Result<crate::models::ChatCompletionResult, String> {
    // Subscription gating: enforced in Rust only when gating_enabled() is
    // flipped on (env OPENLLM_ENFORCE_GATING=1). While off this is a
    // pass-through and the app stays fully free. See SUBSCRIPTION_GATING.md.
    license_manager.require_feature(crate::license_manager::Feature::AgentSessions)?;

    // Server-enforced step ceiling (P1-3): the TS MAX_AGENT_STEPS is a UI
    // preference a DevTools user could raise; this hard cap lives in Rust and
    // cannot be bypassed. Count completed agent turns (assistant messages that
    // carried tool calls) in the transcript and refuse to continue past the
    // ceiling. 300 is far above any legitimate build and well below a runaway
    // loop.
    const MAX_AGENT_STEPS_RUST: usize = 300;
    let steps_taken = messages
        .iter()
        .filter(|m| {
            m.role == "assistant"
                && m.tool_calls
                    .as_ref()
                    .map(|c| !c.is_empty())
                    .unwrap_or(false)
        })
        .count();
    if steps_taken > MAX_AGENT_STEPS_RUST {
        return Err(format!(
            "Agent step ceiling reached ({} steps). Start a new session to continue.",
            MAX_AGENT_STEPS_RUST
        ));
    }

    let provider = provider.as_deref().unwrap_or("");
    let is_ninerouter = provider == "ninerouter";
    let is_openrouter = provider == "openrouter"
        || (provider.is_empty() && model_name.contains('/') && !is_ninerouter);
    let is_openai = provider == "openai";
    let is_claude = provider == "claude";

    // "Data Never Crosses" — enforced here, before ANY provider call. The
    // classification and policy reason are recorded in a signed receipt by the
    // shared gate. A deny is returned to the caller; there is deliberately no
    // silent fallback to a cloud provider.
    let cloud_call = is_ninerouter || is_openrouter || is_openai || is_claude;
    let prompt_text = messages
        .iter()
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    // `model_name` is the server-selected model for this call. `request_id`
    // and `stream_id` arrive over IPC from the renderer and are not treated as
    // authoritative correlation ids; a fresh one is minted by the gate.
    crate::classification::enforce_model_call_routing_with_identity(
        Some(db_path.as_path()),
        &prompt_text,
        if cloud_call { "cloud" } else { "local" },
        if provider.is_empty() { "local" } else { provider },
        crate::classification::RoutingIdentity {
            model_id: Some(model_name.as_str()),
            ..Default::default()
        },
    )
    .map_err(|error| error.to_string())?;

    // Local models: honor Settings → Optimization (num_ctx, GPU, flash attn, …).
    // Cloud models: best-effort per-model window (provider still enforces real limits).
    // BE-02: do not silently swallow DB errors — log + one-time frontend toast.
    let db_settings = match crate::db::open_native_connection(db_path.as_path()) {
        Ok(conn) => match crate::db::get_optimization_settings(&conn) {
            Ok(settings) => Some(settings),
            Err(e) => {
                tracing::warn!(
                    "[coding_agent_chat] Failed to load optimization settings: {}",
                    e
                );
                eprintln!(
                    "[coding_agent_chat] Failed to load optimization settings: {}",
                    e
                );
                emit_settings_load_warning_once(&app_handle, &e.to_string());
                None
            }
        },
        Err(e) => {
            tracing::warn!("[coding_agent_chat] Failed to open DB for settings: {}", e);
            eprintln!("[coding_agent_chat] Failed to open DB for settings: {}", e);
            emit_settings_load_warning_once(&app_handle, &e.to_string());
            None
        }
    };

    // F-risk: num_predict scales with the context window so small local
    // models are not asked for 16k-token completions that OOM or crawl.
    let ctx_for_predict = if is_ninerouter || is_openrouter || is_openai || is_claude {
        cloud_context_window(&model_name)
    } else {
        db_settings.as_ref().map(|s| s.num_ctx).unwrap_or(20480)
    };
    let num_predict = (ctx_for_predict / 8).clamp(2048, 16384);
    let options = if is_ninerouter || is_openrouter || is_openai || is_claude {
        crate::models::ChatOptions {
            temperature: Some(0.1),
            num_ctx: Some(cloud_context_window(&model_name)),
            num_predict: Some(num_predict),
            ..Default::default()
        }
    } else {
        let is_gpu_intensive = db_settings
            .as_ref()
            .map(|s| s.gpu_mode.as_str())
            .unwrap_or("balanced")
            == "gpu_intensive";
        crate::models::ChatOptions {
            temperature: Some(0.1),
            num_predict: Some(num_predict),
            num_ctx: Some(db_settings.as_ref().map(|s| s.num_ctx).unwrap_or(20480)),
            num_gpu: Some(db_settings.as_ref().map(|s| s.num_gpu).unwrap_or(-1)),
            num_batch: Some(if is_gpu_intensive {
                1024
            } else {
                db_settings.as_ref().map(|s| s.num_batch).unwrap_or(512)
            }),
            num_thread: db_settings.as_ref().and_then(|s| {
                if s.num_thread > 0 {
                    Some(s.num_thread)
                } else {
                    None
                }
            }),
            flash_attention: db_settings.as_ref().map(|s| s.flash_attention),
            speculative_decoding: db_settings.as_ref().map(|s| s.speculative_decoding),
            prompt_caching: db_settings.as_ref().map(|s| s.prompt_caching),
            cache_type_k: db_settings.as_ref().map(|s| s.cache_type_k.clone()),
            cache_type_v: db_settings.as_ref().map(|s| s.cache_type_v.clone()),
            use_fit: db_settings.as_ref().map(|s| s.use_fit),
            n_cpu_moe: db_settings.as_ref().and_then(|s| s.n_cpu_moe),
            ubatch_size: db_settings.as_ref().and_then(|s| s.ubatch_size),
            ..Default::default()
        }
    };

    // Subscription gating: enforced in Rust only when gating_enabled() is on.
    if is_ninerouter || is_openrouter || is_openai || is_claude {
        license_manager.require_feature(crate::license_manager::Feature::CloudProviders)?;
    }

    let mut token_count = 0;
    let app_handle_tc = app_handle.clone();

    let result = if is_ninerouter {
        // 9router local proxy — any Bearer token is accepted by the router.
        let key = api_key.unwrap_or_else(|| "ninerouter-local".to_string());
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_ninerouter_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                request_id.clone(),
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert(
                            "stream_id".to_string(),
                            serde_json::Value::String(sid.clone()),
                        );
                    }
                    app_handle.emit("agent-token", &token_event).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e))
                    })
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(obj) = delta_val.as_object_mut() {
                        if let Some(ref sid) = stream_id_delta {
                            obj.insert(
                                "stream_id".to_string(),
                                serde_json::Value::String(sid.clone()),
                            );
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| {
                            crate::error::AppError::RuntimeError(format!(
                                "Failed to emit tool delta: {}",
                                e
                            ))
                        })
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_openrouter {
        let key = api_key.ok_or_else(|| "OpenRouter API key is required for cloud models. Set it in Settings > AI Providers.".to_string())?;
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_openrouter_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                request_id.clone(),
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert(
                            "stream_id".to_string(),
                            serde_json::Value::String(sid.clone()),
                        );
                    }
                    app_handle.emit("agent-token", &token_event).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e))
                    })
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert(
                                "stream_id".to_string(),
                                serde_json::Value::String(sid.clone()),
                            );
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| {
                            crate::error::AppError::RuntimeError(format!(
                                "Failed to emit tool delta: {}",
                                e
                            ))
                        })
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_openai {
        let key = api_key.ok_or_else(|| {
            "OpenAI API key is required. Set it in Settings > AI Providers.".to_string()
        })?;
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_openai_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                request_id.clone(),
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert(
                            "stream_id".to_string(),
                            serde_json::Value::String(sid.clone()),
                        );
                    }
                    app_handle.emit("agent-token", &token_event).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e))
                    })
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert(
                                "stream_id".to_string(),
                                serde_json::Value::String(sid.clone()),
                            );
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| {
                            crate::error::AppError::RuntimeError(format!(
                                "Failed to emit tool delta: {}",
                                e
                            ))
                        })
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_claude {
        let key = api_key.ok_or_else(|| {
            "Claude API key is required. Set it in Settings > AI Providers.".to_string()
        })?;
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_claude_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                request_id.clone(),
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert(
                            "stream_id".to_string(),
                            serde_json::Value::String(sid.clone()),
                        );
                    }
                    app_handle.emit("agent-token", &token_event).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e))
                    })
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert(
                                "stream_id".to_string(),
                                serde_json::Value::String(sid.clone()),
                            );
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| {
                            crate::error::AppError::RuntimeError(format!(
                                "Failed to emit tool delta: {}",
                                e
                            ))
                        })
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else {
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_chat_completion(
                &model_name,
                &messages,
                Some(&options),
                tools.as_ref(),
                false,
                request_id,
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert(
                            "stream_id".to_string(),
                            serde_json::Value::String(sid.clone()),
                        );
                    }
                    app_handle.emit("agent-token", &token_event).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e))
                    })
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert(
                                "stream_id".to_string(),
                                serde_json::Value::String(sid.clone()),
                            );
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| {
                            crate::error::AppError::RuntimeError(format!(
                                "Failed to emit tool delta: {}",
                                e
                            ))
                        })
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    };

    // Audit log for Team/Enterprise tiers.
    let tool_names: Vec<String> = result
        .tool_calls
        .iter()
        .map(|tc| tc.function.name.clone())
        .collect();
    let details = serde_json::json!({
        "model": model_name,
        "provider": if is_openrouter { "openrouter" } else if is_openai { "openai" } else if is_claude { "claude" } else { "local" },
        "tool_count": result.tool_calls.len(),
        "tool_names": tool_names,
        "tokens": result.metrics.as_ref().map(|m| m.eval_tokens + m.prompt_tokens),
    })
    .to_string();
    log_audit_event_at_path(
        db_path.as_path(),
        "tool_call",
        AuditSeverity::Info,
        None,
        None,
        None,
        &details,
    );

    // Record usage metrics for per-member tracking
    if let Some(metrics) = &result.metrics {
        let provider_str = if provider == "openrouter"
            || provider == "openai"
            || provider == "claude"
            || provider == "ninerouter"
        {
            Some(provider.to_string())
        } else {
            Some("local".to_string())
        };
        let user_id = crate::db::open_native_connection(db_path.as_path())
            .ok()
            .and_then(|conn| {
                let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
                conn.query_row(
                    "SELECT email FROM user_profile ORDER BY id DESC LIMIT 1",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .ok()
            });
        let _ = crate::usage_tracker::UsageTracker::record(
            db_path.as_path(),
            user_id,
            None,
            "agent_turn",
            Some(model_name.clone()),
            provider_str,
            metrics.prompt_tokens as i64,
            metrics.eval_tokens as i64,
            Some(metrics.total_duration_ms as i64),
        );
    }

    Ok(result)
}

/// Search for a pattern across files in the workspace
#[tauri::command]
pub async fn search_code(
    query: String,
    workspace_root: String,
    file_pattern: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<SearchResult>, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    crate::sandbox::validate_path(&root, false)?;
    search_code_inner(query, root.to_string_lossy().into_owned(), file_pattern).await
}

async fn search_code_inner(
    query: String,
    workspace_root: String,
    file_pattern: Option<String>,
) -> Result<Vec<SearchResult>, String> {
    let policy = Policy::new(&workspace_root)?;
    let root = policy.workspace_root().to_path_buf();

    let pattern = file_pattern.unwrap_or_default();
    let results = search_recursive(&root, &query, &pattern, &root)?;

    Ok(results)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LintIssue {
    pub path: String,
    pub line: Option<u32>,
    pub message: String,
    pub severity: String, // "error", "warning", "info"
}

/// Run a linter appropriate for the file type and return structured issues
#[tauri::command]
pub async fn run_linter(
    path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<LintIssue>, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    crate::sandbox::validate_path(&root, false)?;
    let root_string = root.to_string_lossy().into_owned();
    run_linter_inner(&path, &root_string, Duration::from_secs(60), None).await
}

/// Inner linter runner with configurable timeout. Exposed for tests.
async fn run_linter_inner(
    path: &str,
    workspace_root: &str,
    timeout: Duration,
    override_program: Option<&str>,
) -> Result<Vec<LintIssue>, String> {
    let policy = Policy::new(workspace_root)?;
    let abs_path = policy.require_scope(path)?;
    let cwd = policy.workspace_root().to_path_buf();
    let ext = abs_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let mut issues = Vec::new();

    match ext.as_str() {
        "ts" | "tsx" | "js" | "jsx" => {
            let program = override_program.unwrap_or("npx");
            let output = run_linter_command(
                program,
                &["tsc", "--noEmit", "--pretty", "false"],
                &cwd,
                timeout,
            )
            .await?;

            let stderr = String::from_utf8_lossy(&output.stderr);
            for line in stderr.lines() {
                if let Some((file_info, msg)) = line.split_once(": error ") {
                    issues.push(LintIssue {
                        path: path.to_string(),
                        line: extract_line_number(file_info),
                        message: msg.to_string(),
                        severity: "error".to_string(),
                    });
                } else if let Some((file_info, msg)) = line.split_once(": warning ") {
                    issues.push(LintIssue {
                        path: path.to_string(),
                        line: extract_line_number(file_info),
                        message: msg.to_string(),
                        severity: "warning".to_string(),
                    });
                }
            }
        }
        "py" => {
            let program = override_program.unwrap_or("python");
            let file_arg = abs_path
                .to_str()
                .ok_or_else(|| "Invalid linter path".to_string())?;
            let output =
                run_linter_command(program, &["-m", "py_compile", file_arg], &cwd, timeout).await?;

            let stderr = String::from_utf8_lossy(&output.stderr);
            for line in stderr.lines() {
                if !line.is_empty() {
                    issues.push(LintIssue {
                        path: path.to_string(),
                        line: None,
                        message: line.to_string(),
                        severity: "error".to_string(),
                    });
                }
            }
        }
        "rs" => {
            let program = override_program.unwrap_or("cargo");
            let output =
                run_linter_command(program, &["check", "--message-format=short"], &cwd, timeout)
                    .await?;

            let stderr = String::from_utf8_lossy(&output.stderr);
            for line in stderr.lines() {
                if line.contains(": error[") || line.contains(": error: ") {
                    issues.push(LintIssue {
                        path: path.to_string(),
                        line: extract_line_number(line),
                        message: line.split(':').last().unwrap_or(line).trim().to_string(),
                        severity: "error".to_string(),
                    });
                } else if line.contains(": warning[") || line.contains(": warning: ") {
                    issues.push(LintIssue {
                        path: path.to_string(),
                        line: extract_line_number(line),
                        message: line.split(':').last().unwrap_or(line).trim().to_string(),
                        severity: "warning".to_string(),
                    });
                }
            }
        }
        _ => {}
    }

    Ok(issues)
}

/// Spawn a linter command, wait for output, and enforce a timeout.
///
/// On timeout the child process is killed and a descriptive error is returned.
async fn run_linter_command(
    program: &str,
    args: &[&str],
    cwd: &Path,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    let command_args: Vec<String> = args.iter().map(|arg| (*arg).to_string()).collect();
    let wrapped = crate::sandbox::wrap_child_command(program, &command_args, cwd)?;
    let mut cmd = tokio::process::Command::new(&wrapped.program);
    cmd.args(&wrapped.args).current_dir(cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn {}: {}", program, e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "No stdout pipe".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "No stderr pipe".to_string())?;
    let stdout_task = tokio::spawn(read_capped_output(stdout));
    let stderr_task = tokio::spawn(read_capped_output(stderr));
    let status = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) => status,
        Ok(Err(e)) => return Err(format!("Failed to run {}: {}", program, e)),
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(format!(
                "{} timed out after {}s",
                program,
                timeout.as_secs_f64()
            ));
        }
    };
    let (stdout_bytes, stdout_truncated) = stdout_task.await.unwrap_or_default();
    let (stderr_bytes, stderr_truncated) = stderr_task.await.unwrap_or_default();
    let mut stdout_bytes = stdout_bytes;
    let mut stderr_bytes = stderr_bytes;
    if stdout_truncated {
        stdout_bytes.extend_from_slice(b"\n... [stdout truncated at 64KB]");
    }
    if stderr_truncated {
        stderr_bytes.extend_from_slice(b"\n... [stderr truncated at 64KB]");
    }
    Ok(std::process::Output {
        status,
        stdout: stdout_bytes,
        stderr: stderr_bytes,
    })
}

const LINTER_OUTPUT_CAP: usize = 64 * 1024;

async fn read_capped_output<R: AsyncRead + Unpin>(mut reader: R) -> (Vec<u8>, bool) {
    let mut output = Vec::with_capacity(LINTER_OUTPUT_CAP);
    let mut chunk = [0u8; 4096];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let remaining = LINTER_OUTPUT_CAP.saturating_sub(output.len());
                if remaining > 0 {
                    output.extend_from_slice(&chunk[..n.min(remaining)]);
                }
                if n > remaining {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (output, truncated)
}

fn extract_line_number(s: &str) -> Option<u32> {
    // Parse line number from "file.ts(10,5)" or "file.rs:10:5"
    let re = regex::Regex::new(r"[(:](\d+)").ok()?;
    let caps = re.captures(s)?;
    caps.get(1)?.as_str().parse().ok()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub workspace_root: String,
    pub name: String,
    pub last_opened_at: String,
}

/// Normalize legacy workspace-root values without changing the meaning of a
/// POSIX path. Backslashes are separators only on Windows, and only Windows
/// paths are case-folded.
pub fn normalize_workspace_root(root: &str) -> String {
    #[cfg(target_os = "windows")]
    let mut normalized = root.replace('\\', "/").to_ascii_lowercase();
    #[cfg(not(target_os = "windows"))]
    let mut normalized = root.to_string();

    let is_root = normalized == "/"
        || (cfg!(target_os = "windows")
            && normalized.len() == 3
            && normalized.as_bytes()[1] == b':'
            && normalized.as_bytes()[2] == b'/');
    if !is_root {
        while normalized.ends_with('/') {
            normalized.pop();
        }
    }
    normalized
}

/// Migrate roots written by older builds. SQL `lower()` is deliberately not
/// used: it corrupts distinct POSIX paths such as `/work/Foo` and `/work/foo`.
fn migrate_workspace_roots(conn: &Connection) -> Result<(), String> {
    let project_rows = {
        let mut stmt = conn
            .prepare("SELECT rowid, workspace_root, name, last_opened_at FROM projects")
            .map_err(|e| format!("Read project roots error: {}", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| format!("Read project roots error: {}", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Read project roots row error: {}", e))?
    };

    let session_rows = {
        let mut stmt = conn
            .prepare("SELECT rowid, workspace_root FROM agent_sessions")
            .map_err(|e| format!("Read session roots error: {}", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("Read session roots error: {}", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Read session roots row error: {}", e))?
    };

    let mut normalized_projects: HashMap<String, (i64, String, String, String)> = HashMap::new();
    for (rowid, root, name, last_opened_at) in project_rows {
        let normalized = normalize_workspace_root(&root);
        let replace = normalized_projects
            .get(&normalized)
            .map(|(existing_rowid, _, _, existing_last_opened_at)| {
                (last_opened_at.as_str(), rowid)
                    > (existing_last_opened_at.as_str(), *existing_rowid)
            })
            .unwrap_or(true);
        if replace {
            normalized_projects.insert(normalized, (rowid, name, last_opened_at, root));
        }
    }

    let projects_need_migration = normalized_projects
        .values()
        .any(|(_, _, _, root)| normalize_workspace_root(root) != *root)
        || normalized_projects.len() != {
            // Compare against the number of rows without retaining a second copy
            // of every project solely for this check.
            let mut stmt = conn
                .prepare("SELECT COUNT(*) FROM projects")
                .map_err(|e| format!("Count project roots error: {}", e))?;
            stmt.query_row([], |row| row.get::<_, i64>(0))
                .map_err(|e| format!("Count project roots error: {}", e))? as usize
        };
    let sessions_need_migration = session_rows
        .iter()
        .any(|(_, root)| normalize_workspace_root(root) != *root);

    if !projects_need_migration && !sessions_need_migration {
        return Ok(());
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Begin workspace-root migration error: {}", e))?;

    if projects_need_migration {
        tx.execute("DELETE FROM projects", [])
            .map_err(|e| format!("Clear legacy projects error: {}", e))?;
        for (root, (_, name, last_opened_at, _)) in normalized_projects {
            tx.execute(
                "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![root, name, last_opened_at],
            )
            .map_err(|e| format!("Rewrite project root error: {}", e))?;
        }
    }

    if sessions_need_migration {
        for (rowid, root) in session_rows {
            let normalized = normalize_workspace_root(&root);
            if normalized != root {
                tx.execute(
                    "UPDATE agent_sessions SET workspace_root = ?1 WHERE rowid = ?2",
                    rusqlite::params![normalized, rowid],
                )
                .map_err(|e| format!("Rewrite session root error: {}", e))?;
            }
        }
    }

    tx.commit()
        .map_err(|e| format!("Commit workspace-root migration error: {}", e))
}

/// Ensure agent_sessions, agent_messages, and projects tables exist
/// Per-process cache of databases whose agent schema has been verified.
/// Steady-state commands then skip all DDL: on Windows every CREATE TABLE /
/// PRAGMA takes database write locks that contend with concurrent connections
/// and stalled sends inside the 15s frontend timeout.
fn agent_schema_verified_paths() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

/// Best-effort canonical key for the cache. Falls back to the raw path string
/// when canonicalization fails (fresh file in a pending directory).
fn schema_cache_key(db_path: &std::path::Path) -> String {
    db_path
        .canonicalize()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| db_path.to_string_lossy().into_owned())
}

pub fn ensure_agent_tables(db_path: &std::path::Path, conn: &Connection) -> Result<(), String> {
    {
        let key = schema_cache_key(db_path);
        let verified = agent_schema_verified_paths().lock().map(|c| c.contains(&key)).unwrap_or(false);
        if verified {
            // Steady state: schema confirmed for this process. FKs still must
            // be enabled per connection (SQLite default is off).
            let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
            return Ok(());
        }
    }
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Enable agent foreign keys error: {e}"))?;
    crate::db::create_agent_tables_ddl(conn)?;

    // Orphan cleanup, legacy FK rebuild, and the workspace-roots migration
    // scan table data and scaled with row count — they stalled every send
    // on mature databases. They live in repair_agent_data_schema(), which
    // runs once per process at startup instead of per command.
    // Enforce FKs for this connection (SQLite defaults them off).
    // DDL completed for this database this process — skip it on every
    // subsequent command (Windows: each DDL takes write locks that contend
    // with concurrent connections and stalled sends).
    if let Ok(mut cache) = agent_schema_verified_paths().lock() {
        cache.insert(schema_cache_key(db_path));
    }
    let _ = conn.execute("PRAGMA foreign_keys = ON", []);
    Ok(())
}

fn ensure_saved_sessions_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS saved_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            title TEXT NOT NULL,
            model_name TEXT NOT NULL,
            workspace_root TEXT NOT NULL,
            checkpoint_ref TEXT,
            messages_json TEXT NOT NULL,
            tool_calls_json TEXT NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_saved_sessions_workspace ON saved_sessions(workspace_root);
        CREATE INDEX IF NOT EXISTS idx_saved_sessions_session_id ON saved_sessions(session_id);"
    ).map_err(|e| format!("Create saved_sessions error: {}", e))
}

/// Data-dependent schema repair: orphan cleanup, legacy FK rebuild, and the
/// workspace-roots migration. These scan table data, so they run ONCE per
/// process at startup — never in the per-command path.
pub(crate) fn repair_agent_data_schema(conn: &Connection) -> Result<(), String> {
    // Remove rows left behind by connections that did not have foreign keys
    // enabled, then rebuild legacy agent_messages tables that lack the
    // canonical cascading FK. SQLite cannot add a FK with ALTER TABLE.
    conn.execute(
        "DELETE FROM agent_messages
         WHERE NOT EXISTS (
             SELECT 1 FROM agent_sessions
             WHERE agent_sessions.id = agent_messages.session_id
         )",
        [],
    )
    .map_err(|e| format!("Clean orphan agent messages error: {e}"))?;
    let has_session_fk = conn
        .prepare("PRAGMA foreign_key_list(agent_messages)")
        .map_err(|e| format!("Inspect agent message foreign keys error: {e}"))?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|e| format!("Read agent message foreign keys error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Parse agent message foreign keys error: {e}"))?
        .iter()
        .any(|(table, column, action)| {
            table == "agent_sessions"
                && column == "session_id"
                && action.eq_ignore_ascii_case("CASCADE")
        });
    if !has_session_fk {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("Begin agent message FK repair error: {e}"))?;
        tx.execute_batch(
            "CREATE TABLE agent_messages_repaired (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool')),
                content TEXT NOT NULL,
                tool_calls_json TEXT,
                created_at TEXT NOT NULL,
                attachment_name TEXT,
                FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
            );
            INSERT OR IGNORE INTO agent_messages_repaired
                (id, session_id, role, content, tool_calls_json, created_at, attachment_name)
            SELECT id, session_id, role, content, tool_calls_json, created_at, attachment_name
            FROM agent_messages;
            DROP TABLE agent_messages;
            ALTER TABLE agent_messages_repaired RENAME TO agent_messages;
            CREATE INDEX idx_agent_messages_session_id ON agent_messages(session_id);",
        )
        .map_err(|e| format!("Repair agent message foreign key error: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Commit agent message FK repair error: {e}"))?;
    }
    migrate_workspace_roots(conn)?;
    Ok(())
}

/// Conn-only variant for startup/verification paths where the db file path
/// is not at hand: DDL always runs (no per-process cache). The cached path
/// (`ensure_agent_tables(db_path, ...)`) is what per-command callers use.
pub fn ensure_agent_tables_unconditional(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Enable agent foreign keys error: {e}"))?;
    crate::db::create_agent_tables_ddl(conn)?;
    let _ = conn.execute("PRAGMA foreign_keys = ON", []);
    Ok(())
}

/// Idempotent native schema owner. This runs before any frontend command or
/// database handle can be used, and is safe to repeat after a manual wipe.
pub(crate) fn ensure_all_schema(conn: &Connection) -> Result<(), String> {
    crate::db::ensure_complete_schema(conn)?;
    // Startup/verification path: conn-only, so run the DDL unconditionally
    // (the per-process cache path needs the db file path).
    ensure_agent_tables_unconditional(conn)?;
    crate::commands::ensure_optimization_settings_schema(conn)?;
    let _ = crate::license_manager::ensure_license_tables(conn);
    repair_agent_data_schema(conn)
}

/// Convenience wrapper so non-command callers (e.g. verification harnesses)
/// can stand up the schema from a DB path without constructing a `Connection`.
pub fn ensure_schema_db(db_path: &std::path::Path) -> Result<(), String> {
    let conn = open_db_connection(db_path)?;
    ensure_all_schema(&conn)
}

/// Open the SQLite database and set a busy timeout for concurrent access.
pub(crate) fn open_db_connection(db_path: &std::path::Path) -> Result<Connection, String> {
    crate::db::open_native_connection(db_path).map_err(|e| format!("DB error: {}", e))
}

// ─── Project Persistence ───

pub fn list_projects_db(db_path: &std::path::Path) -> Result<Vec<Project>, String> {
    let conn = open_db_connection(db_path)?;
    ensure_agent_tables(db_path, &conn)?;
    let mut stmt = conn.prepare(
        "SELECT workspace_root, name, last_opened_at FROM projects ORDER BY last_opened_at DESC"
    ).map_err(|e| format!("Query error: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Project {
                workspace_root: row.get(0)?,
                name: row.get(1)?,
                last_opened_at: row.get(2)?,
            })
        })
        .map_err(|e| format!("Query error: {}", e))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {}", e))
}

#[tauri::command]
pub async fn list_projects(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<Project>, String> {
    list_projects_db(db_path.as_path())
}

pub fn upsert_project_db(
    db_path: &std::path::Path,
    workspace_root: String,
    name: String,
) -> Result<Project, String> {
    let conn = open_db_connection(db_path)?;
    ensure_agent_tables(db_path, &conn)?;
    let workspace_root = normalize_workspace_root(&workspace_root);
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(workspace_root) DO UPDATE SET name = excluded.name, last_opened_at = excluded.last_opened_at",
        rusqlite::params![&workspace_root, name, now],
    ).map_err(|e| format!("Upsert error: {}", e))?;
    Ok(Project {
        workspace_root,
        name,
        last_opened_at: now,
    })
}

#[tauri::command]
pub async fn upsert_project(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
    name: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Project, String> {
    let canonical = workspace_state.require_workspace(&workspace_root)?;
    upsert_project_db(
        db_path.as_path(),
        canonical.to_string_lossy().into_owned(),
        name,
    )
}

pub fn delete_project_db(db_path: &std::path::Path, workspace_root: String) -> Result<(), String> {
    let mut conn = open_db_connection(db_path)?;
    ensure_agent_tables(db_path, &conn)?;
    let workspace_root = normalize_workspace_root(&workspace_root);
    let tx = conn
        .transaction()
        .map_err(|e| format!("Begin project deletion transaction error: {}", e))?;
    // Cascade: explicitly delete agent_messages first for databases created
    // before foreign-key enforcement was enabled.
    tx.execute(
        "DELETE FROM agent_messages WHERE session_id IN (
            SELECT id FROM agent_sessions
            WHERE workspace_root = ?1
        )",
        rusqlite::params![workspace_root],
    )
    .map_err(|e| format!("Delete messages error: {}", e))?;
    tx.execute(
        "DELETE FROM agent_sessions WHERE workspace_root = ?1",
        rusqlite::params![workspace_root],
    )
    .map_err(|e| format!("Delete sessions error: {}", e))?;
    tx.execute(
        "DELETE FROM projects WHERE workspace_root = ?1",
        rusqlite::params![workspace_root],
    )
    .map_err(|e| format!("Delete error: {}", e))?;
    tx.commit()
        .map_err(|e| format!("Commit project deletion error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_project(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let canonical = workspace_state.require_workspace(&workspace_root)?;
    delete_project_db(db_path.as_path(), canonical.to_string_lossy().into_owned())
}

// ─── Agent Session Persistence ───

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSession {
    pub id: String,
    pub title: String,
    pub model_name: String,
    pub workspace_root: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMessageRow {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub tool_calls_json: Option<String>,
    pub created_at: String,
    pub attachment_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedAgentSession {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub model_name: String,
    pub workspace_root: String,
    pub checkpoint_ref: Option<String>,
    pub messages: Vec<AgentMessageRow>,
    pub tool_calls: Vec<serde_json::Value>,
    pub metadata: serde_json::Value,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Verify that a session belongs to the currently pinned workspace before any
/// message read or mutation. Session IDs are opaque, but they are still
/// database keys and must not become a cross-project read/write capability.
fn require_agent_session_workspace(
    conn: &Connection,
    session_id: &str,
    workspace_state: &WorkspaceState,
) -> Result<(), String> {
    let active = workspace_state.get()?;
    let stored: String = conn
        .query_row(
            "SELECT workspace_root FROM agent_sessions WHERE id = ?1",
            rusqlite::params![session_id],
            |row| row.get(0),
        )
        .map_err(|_| "Agent session does not exist".to_string())?;
    let stored = PathBuf::from(stored)
        .canonicalize()
        .map_err(|e| format!("Agent session workspace is unavailable: {}", e))?;
    let same_workspace = if cfg!(target_os = "windows") {
        stored
            .to_string_lossy()
            .eq_ignore_ascii_case(&active.to_string_lossy())
    } else {
        stored == active
    };
    if same_workspace {
        Ok(())
    } else {
        Err("Agent session belongs to a different workspace".to_string())
    }
}

pub fn create_agent_session_db(
    db_path: &std::path::Path,
    title: String,
    model_name: String,
    workspace_root: String,
) -> Result<AgentSession, String> {
    let timing = std::time::Instant::now();
    let conn = open_db_connection(db_path)?;
    let open_ms = timing.elapsed().as_millis();
    let schema_start = std::time::Instant::now();
    ensure_agent_tables(db_path, &conn)?;
    let schema_ms = schema_start.elapsed().as_millis();
    let workspace_root = normalize_workspace_root(&workspace_root);
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![id, title, model_name, workspace_root, now, now],
    ).map_err(|e| format!("Insert error: {}", e))?;
        eprintln!(
        "[DB-TIMING] create_agent_session open={open_ms}ms schema={schema_ms}ms total={}ms",
        timing.elapsed().as_millis()
    );
Ok(AgentSession {
        id,
        title,
        model_name,
        workspace_root,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn create_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    title: String,
    model_name: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<AgentSession, String> {
    // Per-phase timing: a 15s frontend timeout needs the terminal to name
    // which phase ate it (license / workspace / db open / schema / insert).
    let t0 = std::time::Instant::now();
    eprintln!("[DB-TIMING] create_agent_session invoked");
    // Subscription gating: enforced in Rust only when gating_enabled() is on.
    license_manager.require_feature(crate::license_manager::Feature::AgentSessions)?;
    license_manager.check_usage(crate::license_manager::Feature::AgentSessions)?;
    eprintln!("[DB-TIMING]   license ok at {}ms", t0.elapsed().as_millis());
    let canonical = workspace_state.require_workspace(&workspace_root)?;
    eprintln!(
        "[DB-TIMING]   workspace ok at {}ms ({})",
        t0.elapsed().as_millis(),
        canonical.to_string_lossy()
    );
    create_agent_session_db(
        db_path.as_path(),
        title,
        model_name,
        canonical.to_string_lossy().into_owned(),
    )
    .map(|session| {
        eprintln!(
            "[DB-TIMING]   session created at {}ms",
            t0.elapsed().as_millis()
        );
        session
    })
}

pub fn list_agent_sessions_db(
    db_path: &std::path::Path,
    workspace_root: String,
) -> Result<Vec<AgentSession>, String> {
    let conn = open_db_connection(db_path)?;
    ensure_agent_tables(db_path, &conn)?;
    let workspace_root = normalize_workspace_root(&workspace_root);
    let mut stmt = conn.prepare(
        "SELECT id, title, model_name, workspace_root, created_at, updated_at FROM agent_sessions WHERE workspace_root = ?1 ORDER BY updated_at DESC"
    ).map_err(|e| format!("Query error: {}", e))?;
    let rows = stmt
        .query_map(rusqlite::params![workspace_root], |row| {
            Ok(AgentSession {
                id: row.get(0)?,
                title: row.get(1)?,
                model_name: row.get(2)?,
                workspace_root: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| format!("Query error: {}", e))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {}", e))
}

#[tauri::command]
pub async fn list_agent_sessions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<AgentSession>, String> {
    let canonical = workspace_state.require_workspace(&workspace_root)?;
    list_agent_sessions_db(db_path.as_path(), canonical.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn get_agent_messages(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    limit: Option<i64>,
    before_id: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<AgentMessageRow>, String> {
    let conn = open_db_connection(db_path.as_path())?;
    require_agent_session_workspace(&conn, &session_id, &workspace_state)?;
    // Pagination: when `before_id` is set we want the page of messages that
    // precede it (older), so fetch DESC up to `limit` then reverse to ASC.
    // Otherwise fetch normally ASC, optionally capped to the last `limit`.
    let rows: Vec<AgentMessageRow> = if let Some(before) = before_id {
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, role, content, tool_calls_json, created_at, attachment_name \
                 FROM agent_messages \
                 WHERE session_id = ?1 AND id < ?2 \
                 ORDER BY created_at DESC, id DESC LIMIT ?3",
            )
            .map_err(|e| format!("Query error: {}", e))?;
        let limit = limit.unwrap_or(10);
        let mapped = stmt
            .query_map(rusqlite::params![session_id, before, limit], |row| {
                Ok(AgentMessageRow {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    tool_calls_json: row.get(4)?,
                    created_at: row.get(5)?,
                    attachment_name: row.get(6)?,
                })
            })
            .map_err(|e| format!("Query error: {}", e))?;
        let mut collected: Vec<AgentMessageRow> = mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {}", e))?;
        collected.reverse();
        collected
    } else {
        let sql = if limit.is_some() {
            "SELECT id, session_id, role, content, tool_calls_json, created_at, attachment_name \
             FROM agent_messages WHERE session_id = ?1 \
             ORDER BY created_at ASC, id ASC LIMIT ?2"
        } else {
            "SELECT id, session_id, role, content, tool_calls_json, created_at, attachment_name \
             FROM agent_messages WHERE session_id = ?1 \
             ORDER BY created_at ASC, id ASC"
        };
        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| format!("Query error: {}", e))?;
        let map_row = |row: &rusqlite::Row| -> Result<AgentMessageRow, rusqlite::Error> {
            Ok(AgentMessageRow {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                tool_calls_json: row.get(4)?,
                created_at: row.get(5)?,
                attachment_name: row.get(6)?,
            })
        };
        let mapped = if let Some(limit) = limit {
            stmt.query_map(rusqlite::params![session_id, limit], map_row)
        } else {
            stmt.query_map(rusqlite::params![session_id], map_row)
        }
        .map_err(|e| format!("Query error: {}", e))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {}", e))?
    };
    Ok(rows)
}

#[tauri::command]
pub async fn save_agent_message(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    role: String,
    content: String,
    tool_calls_json: Option<String>,
    // Optional name of a file the user attached to this message (chat parity).
    attachment_name: Option<String>,
    // Optional client-supplied message id. When provided, the row is upserted
    // so hydrate/re-save cycles never create duplicate messages.
    id: Option<String>,
    // Optional client-supplied created_at (RFC3339). Preserves ordering when
    // the frontend already assigned a timestamp.
    created_at: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<AgentMessageRow, String> {
    let conn = open_db_connection(db_path.as_path())?;
    require_agent_session_workspace(&conn, &session_id, &workspace_state)?;
    let id = id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if let Ok(existing_session_id) = conn.query_row::<String, _, _>(
        "SELECT session_id FROM agent_messages WHERE id = ?1",
        rusqlite::params![&id],
        |row| row.get(0),
    ) {
        if existing_session_id != session_id {
            return Err("Message id belongs to a different session".to_string());
        }
    }
    let now = created_at
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
    conn.execute(
        "INSERT INTO agent_messages (id, session_id, role, content, tool_calls_json, created_at, attachment_name)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
           session_id = excluded.session_id,
           role = excluded.role,
           content = excluded.content,
           tool_calls_json = excluded.tool_calls_json,
           attachment_name = excluded.attachment_name",
        rusqlite::params![id, session_id, role, content, tool_calls_json, now, attachment_name],
    ).map_err(|e| format!("Insert error: {}", e))?;
    // Update session's updated_at
    let touch = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE agent_sessions SET updated_at = ?1 WHERE id = ?2",
        rusqlite::params![touch, session_id],
    )
    .map_err(|e| format!("Update error: {}", e))?;
    Ok(AgentMessageRow {
        id,
        session_id,
        role,
        content,
        tool_calls_json,
        created_at: now,
        attachment_name,
    })
}

#[tauri::command]
pub async fn clear_agent_messages(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
    require_agent_session_workspace(&conn, &session_id, &workspace_state)?;
    conn.execute(
        "DELETE FROM agent_messages WHERE session_id = ?1",
        rusqlite::params![session_id],
    )
    .map_err(|e| format!("Delete messages error: {}", e))?;
    Ok(())
}

/// Keep the oldest `keep_count` messages of a session and delete the rest.
///
/// Used by the Rewind feature: after restoring a checkpoint, the persisted
/// conversation must match the truncated in-memory one, otherwise a session
/// reload resurrects the rewound-away turns.
#[tauri::command]
pub async fn truncate_agent_messages(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    keep_count: usize,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
    require_agent_session_workspace(&conn, &session_id, &workspace_state)?;
    conn.execute(
        "DELETE FROM agent_messages \
         WHERE session_id = ?1 AND id NOT IN ( \
           SELECT id FROM agent_messages \
           WHERE session_id = ?1 \
           ORDER BY created_at ASC, rowid ASC \
           LIMIT ?2 \
         )",
        rusqlite::params![session_id, keep_count as i64],
    )
    .map_err(|e| format!("Truncate messages error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn rename_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
    require_agent_session_workspace(&conn, &session_id, &workspace_state)?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE agent_sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
        rusqlite::params![title, now, session_id],
    )
    .map_err(|e| format!("Update title error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
    require_agent_session_workspace(&conn, &session_id, &workspace_state)?;
    conn.execute(
        "DELETE FROM agent_messages WHERE session_id = ?1",
        rusqlite::params![session_id],
    )
    .map_err(|e| format!("Delete messages error: {}", e))?;
    conn.execute(
        "DELETE FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
    )
    .map_err(|e| format!("Delete session error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn save_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
    checkpoint_ref: Option<String>,
) -> Result<SavedAgentSession, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    ensure_agent_tables(db_path.as_path(), &conn)?;
    ensure_saved_sessions_table(&conn)?;

    // Load session metadata
    let (model_name, workspace_root): (String, String) = conn.query_row(
        "SELECT model_name, workspace_root FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).map_err(|e| format!("Session not found: {e}"))?;

    // Load messages
    let mut stmt = conn.prepare(
        "SELECT id, session_id, role, content, tool_calls_json, created_at, attachment_name FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC"
    ).map_err(|e| format!("Prepare error: {e}"))?;
    let messages: Vec<AgentMessageRow> = stmt
        .query_map(rusqlite::params![session_id], |row| {
            Ok(AgentMessageRow {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                tool_calls_json: row.get(4)?,
                created_at: row.get(5)?,
                attachment_name: row.get(6)?,
            })
        })
        .map_err(|e| format!("Query error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;

    // Build snapshot
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();
    let tool_calls: Vec<serde_json::Value> = messages
        .iter()
        .filter_map(|m| {
            m.tool_calls_json
                .as_ref()
                .and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(s).ok())
        })
        .flatten()
        .collect();
    let metadata = serde_json::json!({ "message_count": messages.len() });

    let messages_json = serde_json::to_string(&messages)
        .map_err(|e| format!("Serialize messages error: {e}"))?;
    let tool_calls_json = serde_json::to_string(&tool_calls)
        .map_err(|e| format!("Serialize tool calls error: {e}"))?;
    let metadata_json = serde_json::to_string(&metadata)
        .map_err(|e| format!("Serialize metadata error: {e}"))?;

    conn.execute(
        "INSERT INTO saved_sessions (id, session_id, title, model_name, workspace_root, checkpoint_ref, messages_json, tool_calls_json, metadata_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            id, session_id, title, model_name, workspace_root, checkpoint_ref,
            messages_json, tool_calls_json, metadata_json, now, now
        ],
    ).map_err(|e| format!("Insert saved session error: {e}"))?;

    Ok(SavedAgentSession {
        id,
        session_id,
        title,
        model_name,
        workspace_root,
        checkpoint_ref,
        messages,
        tool_calls,
        metadata,
        created_at: now,
        updated_at: now,
    })
}

#[tauri::command]
pub fn list_saved_sessions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
) -> Result<Vec<SavedAgentSession>, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    ensure_saved_sessions_table(&conn)?;

    let mut stmt = conn.prepare(
        "SELECT id, session_id, title, model_name, workspace_root, checkpoint_ref, messages_json, tool_calls_json, metadata_json, created_at, updated_at
         FROM saved_sessions
         WHERE lower(replace(workspace_root, '\\', '/')) = lower(replace(?1, '\\', '/'))
         ORDER BY updated_at DESC"
    ).map_err(|e| format!("Prepare error: {e}"))?;

    let rows = stmt.query_map(rusqlite::params![workspace_root], |row| {
        let messages_json: String = row.get(6)?;
        let tool_calls_json: String = row.get(7)?;
        let metadata_json: String = row.get(8)?;
        let messages: Vec<AgentMessageRow> = serde_json::from_str(&messages_json).unwrap_or_default();
        let tool_calls: Vec<serde_json::Value> = serde_json::from_str(&tool_calls_json).unwrap_or_default();
        let metadata: serde_json::Value = serde_json::from_str(&metadata_json).unwrap_or_else(|_| serde_json::json!({}));
        Ok(SavedAgentSession {
            id: row.get(0)?,
            session_id: row.get(1)?,
            title: row.get(2)?,
            model_name: row.get(3)?,
            workspace_root: row.get(4)?,
            checkpoint_ref: row.get(5)?,
            messages,
            tool_calls,
            metadata,
            created_at: row.get(9)?,
            updated_at: row.get(10)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))
}

#[tauri::command]
pub fn delete_saved_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
) -> Result<(), String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    ensure_saved_sessions_table(&conn)?;
    conn.execute("DELETE FROM saved_sessions WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn restore_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    saved_session_id: String,
) -> Result<AgentSession, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    ensure_agent_tables(db_path.as_path(), &conn)?;
    ensure_saved_sessions_table(&conn)?;

    // Load the saved snapshot
    let mut stmt = conn.prepare(
        "SELECT id, session_id, title, model_name, workspace_root, checkpoint_ref, messages_json, tool_calls_json, metadata_json, created_at, updated_at
         FROM saved_sessions WHERE id = ?1"
    ).map_err(|e| format!("Prepare error: {e}"))?;
    let saved: SavedAgentSession = stmt.query_row(rusqlite::params![saved_session_id], |row| {
        let messages_json: String = row.get(6)?;
        let tool_calls_json: String = row.get(7)?;
        let metadata_json: String = row.get(8)?;
        let messages: Vec<AgentMessageRow> = serde_json::from_str(&messages_json).unwrap_or_default();
        let tool_calls: Vec<serde_json::Value> = serde_json::from_str(&tool_calls_json).unwrap_or_default();
        let metadata: serde_json::Value = serde_json::from_str(&metadata_json).unwrap_or_else(|_| serde_json::json!({}));
        Ok(SavedAgentSession {
            id: row.get(0)?,
            session_id: row.get(1)?,
            title: row.get(2)?,
            model_name: row.get(3)?,
            workspace_root: row.get(4)?,
            checkpoint_ref: row.get(5)?,
            messages,
            tool_calls,
            metadata,
            created_at: row.get(9)?,
            updated_at: row.get(10)?,
        })
    }).map_err(|e| format!("Saved session not found: {e}"))?;

    // Restore the git checkpoint if one was captured.
    if let Some(ref checkpoint_ref) = saved.checkpoint_ref {
        let mut cmd = std::process::Command::new("git");
        cmd.args(["reset", "--hard", checkpoint_ref])
            .current_dir(&saved.workspace_root);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let output = cmd.output().map_err(|e| format!("Failed to run git reset: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Failed to restore checkpoint {checkpoint_ref}: {stderr}"));
        }
    }

    // Create a new agent session from the snapshot.
    let new_session_id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let title = format!("{} (restored)", saved.title);
    conn.execute(
        "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![new_session_id, title, saved.model_name, saved.workspace_root, now, now],
    ).map_err(|e| format!("Create session error: {e}"))?;

    // Replay messages into the new session, preserving original content/tool_calls.
    for msg in saved.messages {
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, tool_calls_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![id, new_session_id, msg.role, msg.content, msg.tool_calls_json, now],
        ).map_err(|e| format!("Insert restored message error: {e}"))?;
    }

    Ok(AgentSession {
        id: new_session_id,
        title,
        model_name: saved.model_name,
        workspace_root: saved.workspace_root,
        created_at: now.clone(),
        updated_at: now,
    })
}

// ─── Project Persistence ───

fn ensure_project_tables(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS projects (
            workspace_root TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            last_opened_at TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| format!("Create projects error: {e}"))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_projects_last_opened_at ON projects(last_opened_at DESC)",
        [],
    )
    .map_err(|e| format!("Create projects index error: {e}"))?;
    Ok(())
}

// ─── Git Checkpoints ───

fn validate_git_workspace_root(
    workspace_root: &str,
    workspace_state: &WorkspaceState,
) -> Result<Policy, String> {
    let canonical_root = workspace_state.require_workspace(workspace_root)?;
    let policy = Policy::new(canonical_root)?;
    crate::sandbox::validate_path(policy.workspace_root(), false)?;
    Ok(policy)
}

#[tauri::command]
pub async fn git_checkpoint(
    workspace_root: String,
    message: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    validate_git_workspace_root(&workspace_root, &workspace_state)?;
    git_checkpoint_inner(workspace_root, message).await
}

/// Testable implementation for the fixed checkpoint commit operation. The
/// registered IPC wrapper above supplies the application workspace guard.
pub(crate) async fn git_checkpoint_inner(
    workspace_root: String,
    message: String,
) -> Result<(), String> {
    reject_parent_dir_in_root(&workspace_root)?;
    let commit_message = format!("checkpoint: {}", message);
    validate_git_commit_message(&commit_message)?;
    let policy = Policy::new(&workspace_root)?;
    let cwd = policy.workspace_root().to_path_buf();
    if !cwd.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }

    stage_safe_workspace(&cwd)?;

    let commit_args = vec![
        "commit".to_string(),
        "-m".to_string(),
        commit_message.clone(),
        "--allow-empty".to_string(),
    ];
    let wrapped = crate::sandbox::wrap_child_command("git", &commit_args, &cwd)?;
    let mut cmd = std::process::Command::new(&wrapped.program);
    cmd.args(&wrapped.args).current_dir(&cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to run git commit: {}", e))?;

    if !output.status.success() {
        return Err(format!(
            "git commit failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    Ok(())
}

/// Commit the current workspace through an explicit high-level operation.
/// Generic `run_git_command` intentionally does not expose workspace staging.
#[tauri::command]
pub async fn git_commit_workspace(
    workspace_root: String,
    message: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    validate_git_workspace_root(&workspace_root, &workspace_state)?;
    git_commit_workspace_inner(workspace_root, message).await
}

pub(crate) async fn git_commit_workspace_inner(
    workspace_root: String,
    message: String,
) -> Result<String, String> {
    reject_parent_dir_in_root(&workspace_root)?;
    validate_git_commit_message(&message)?;
    let policy = Policy::new(&workspace_root)?;
    let cwd = policy.workspace_root().to_path_buf();
    if !cwd.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }

    stage_safe_workspace(&cwd)?;

    let commit_args = vec!["commit".to_string(), "-m".to_string(), message.clone()];
    let wrapped = crate::sandbox::wrap_child_command("git", &commit_args, &cwd)?;
    let mut commit = std::process::Command::new(&wrapped.program);
    commit.args(&wrapped.args).current_dir(&cwd);
    #[cfg(target_os = "windows")]
    commit.creation_flags(CREATE_NO_WINDOW);
    let output = commit
        .output()
        .map_err(|e| format!("Failed to run git commit: {}", e))?;
    if !output.status.success() {
        return Err(format!(
            "git commit failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Stage workspace changes while keeping runtime/audit material out of the
/// index. Existing staged sensitive paths are rejected rather than silently
/// committing them.
fn stage_safe_workspace(cwd: &Path) -> Result<(), String> {
    let add_args = vec![
        "add".to_string(),
        "--all".to_string(),
        "--".to_string(),
        ".".to_string(),
        ":(exclude).openllm".to_string(),
        // Mirror the frontend checkpoint exclusions: secret material must
        // never ride an auto-commit. Glob excludes cover key/cert suffixes a
        // name list cannot enumerate.
        ":(exclude).env".to_string(),
        ":(exclude).env.*".to_string(),
        ":(exclude)*.pem".to_string(),
        ":(exclude)*.key".to_string(),
        ":(exclude)*.p12".to_string(),
        ":(exclude)*.pfx".to_string(),
        ":(exclude)*.keystore".to_string(),
        ":(exclude)*.jks".to_string(),
        ":(exclude)id_rsa*".to_string(),
        ":(exclude)id_dsa*".to_string(),
        ":(exclude)id_ecdsa*".to_string(),
        ":(exclude)id_ed25519*".to_string(),
        ":(exclude)credentials.json".to_string(),
        ":(exclude).npmrc".to_string(),
        ":(exclude).pypirc".to_string(),
        ":(exclude).netrc".to_string(),
        ":(exclude).htpasswd".to_string(),
        ":(exclude)secrets.yaml".to_string(),
        ":(exclude)secrets.yml".to_string(),
        ":(exclude)secrets.json".to_string(),
    ];
    let wrapped = crate::sandbox::wrap_child_command("git", &add_args, cwd)?;
    let mut add = std::process::Command::new(&wrapped.program);
    add.args(&wrapped.args).current_dir(cwd);
    #[cfg(target_os = "windows")]
    add.creation_flags(CREATE_NO_WINDOW);
    let add_output = add
        .output()
        .map_err(|e| format!("Failed to run git add: {}", e))?;
    if !add_output.status.success() {
        return Err(format!(
            "git add failed: {}",
            String::from_utf8_lossy(&add_output.stderr)
        ));
    }

    let diff_args = vec![
        "diff".to_string(),
        "--cached".to_string(),
        "--name-only".to_string(),
        "-z".to_string(),
        "--".to_string(),
    ];
    let wrapped = crate::sandbox::wrap_child_command("git", &diff_args, cwd)?;
    let mut diff = std::process::Command::new(&wrapped.program);
    diff.args(&wrapped.args).current_dir(cwd);
    #[cfg(target_os = "windows")]
    diff.creation_flags(CREATE_NO_WINDOW);
    let staged = diff
        .output()
        .map_err(|e| format!("Failed to inspect staged files: {}", e))?;
    if !staged.status.success() {
        return Err(format!(
            "Failed to inspect staged files: {}",
            String::from_utf8_lossy(&staged.stderr)
        ));
    }

    if String::from_utf8_lossy(&staged.stdout)
        .split('\0')
        .filter(|path| !path.is_empty())
        .any(is_sensitive_workspace_path)
    {
        return Err("Refusing to commit staged .openllm runtime or audit data".to_string());
    }
    if String::from_utf8_lossy(&staged.stdout)
        .split('\0')
        .filter(|path| !path.is_empty())
        .any(is_secret_workspace_file)
    {
        return Err("Refusing to commit staged secret material (.env, keys, credentials)".to_string());
    }
    Ok(())
}

fn is_sensitive_workspace_path(path: &str) -> bool {
    path.replace('\\', "/").split('/').any(|part| {
        #[cfg(target_os = "windows")]
        {
            part.eq_ignore_ascii_case(".openllm")
        }
        #[cfg(not(target_os = "windows"))]
        {
            part == ".openllm"
        }
    })
}

/// Names and suffixes whose staged presence means secret material, mirroring
/// the checkpoint exclusion list in the frontend (`checkpoint.ts`).
fn is_secret_workspace_file(path: &str) -> bool {
    let name = path
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(
        name.as_str(),
        ".env"
            | ".env.local"
            | ".env.development"
            | ".env.production"
            | ".env.test"
            | "credentials.json"
            | ".npmrc"
            | ".pypirc"
            | ".netrc"
            | ".htpasswd"
            | "secrets.yaml"
            | "secrets.yml"
            | "secrets.json"
    ) {
        return true;
    }
    [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
}

/// Validate a path argument that Git will resolve from `workspace_root`.
///
/// `git` accepts paths beginning with `-` as options unless `--` is used, so
/// callers must decide where an argument is a path before reaching this
/// helper. Existing ancestors are canonicalized as well as the final path so
/// a symlink cannot turn an apparently in-scope path into an escape.
fn validate_git_workspace_path(arg: &str, workspace_root: &Path) -> Result<(), String> {
    if arg.is_empty() {
        return Err("Git path arguments must not be empty".to_string());
    }

    // A leading `:` enables Git pathspec magic (including exclude and attr
    // selectors). The coding callers pass literal workspace paths, so do not
    // accept pathspec syntax through this generic command.
    if arg.starts_with(':') {
        return Err("Git pathspec magic is not allowed".to_string());
    }

    // `Path::components` treats a backslash as a normal character on Unix,
    // while Git accepts it as a separator on Windows. Check both spellings so
    // the same policy applies to arguments received on either platform.
    if Path::new(arg)
        .components()
        .any(|component| component == Component::ParentDir)
        || arg.replace('\\', "/").split('/').any(|part| part == "..")
    {
        return Err("Git argument contains parent-directory traversal".to_string());
    }

    let resolved = crate::policy::require_workspace_scope(arg, workspace_root)?;

    // Check the final path when it exists. If it does not, walk up to the
    // nearest existing ancestor so a symlink such as `link/new-file` is still
    // checked against its canonical target.
    let mut candidate = resolved.clone();
    loop {
        match candidate.canonicalize() {
            Ok(canonical) => {
                crate::policy::require_workspace_scope(
                    canonical
                        .to_str()
                        .ok_or_else(|| "Git path is not valid UTF-8".to_string())?,
                    workspace_root,
                )?;
                break;
            }
            Err(_) if candidate.pop() => {}
            Err(_) => break,
        }
    }

    Ok(())
}

fn validate_git_ref_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 255 || name.starts_with('-') {
        return Err("Git ref name is invalid".to_string());
    }

    // Keep branch/ref creation deliberately narrower than Git's full refname
    // grammar. This prevents option-like and shell-significant names while
    // retaining ordinary names such as `feature/ui-123`.
    if !name
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '/'))
    {
        return Err("Git ref name contains unsafe characters".to_string());
    }

    if name == "."
        || name == ".."
        || name.contains("..")
        || name.contains("//")
        || name.contains("@{")
        || name.ends_with('/')
        || name.ends_with('.')
    {
        return Err("Git ref name is invalid".to_string());
    }

    for component in name.split('/') {
        if component.is_empty()
            || component == "."
            || component == ".."
            || component.starts_with('.')
            || component.ends_with(".lock")
        {
            return Err("Git ref name is invalid".to_string());
        }
    }

    Ok(())
}

fn validate_git_commit_message(message: &str) -> Result<(), String> {
    if message.is_empty() || message.len() > 4096 || message.chars().any(char::is_control) {
        return Err("Git commit message is invalid".to_string());
    }
    Ok(())
}

fn validate_git_revision(revision: &str) -> Result<(), String> {
    if !(7..=64).contains(&revision.len()) || !revision.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err("Git checkpoint revision is invalid".to_string());
    }
    Ok(())
}

fn validate_git_status_args(args: &[String]) -> Result<(), String> {
    if args.len() == 1 {
        return Ok(());
    }

    let mut porcelain = false;
    let mut branch = false;
    for arg in &args[1..] {
        match arg.as_str() {
            "--porcelain" | "--porcelain=v1" | "--short" if !porcelain => {
                porcelain = true;
            }
            "-b" | "--branch" if !branch => {
                branch = true;
            }
            _ => return Err("Git status arguments are not allowed".to_string()),
        }
    }

    Ok(())
}

fn validate_git_diff_args(args: &[String], workspace_root: &Path) -> Result<(), String> {
    match args {
        [command] if command == "diff" => Ok(()),
        [command, flag] if command == "diff" && flag == "--shortstat" => Ok(()),
        [command, path] if command == "diff" && !path.starts_with('-') => {
            validate_git_workspace_path(path, workspace_root)
        }
        [command, separator, path] if command == "diff" && separator == "--" => {
            validate_git_workspace_path(path, workspace_root)
        }
        _ => Err("Git diff arguments are not allowed".to_string()),
    }
}

fn validate_git_add_args(args: &[String], workspace_root: &Path) -> Result<(), String> {
    if args.len() < 2 || args[0] != "add" {
        return Err("Git add arguments are not allowed".to_string());
    }

    let paths = if args[1] == "--" {
        &args[2..]
    } else {
        &args[1..]
    };
    if paths.is_empty() {
        return Err("Git add arguments are not allowed".to_string());
    }

    for path in paths {
        if args[1] != "--" && path.starts_with('-') {
            return Err("Git add arguments are not allowed".to_string());
        }
        validate_git_workspace_path(path, workspace_root)?;
    }
    Ok(())
}

fn validate_git_commit_args(args: &[String]) -> Result<(), String> {
    if args.len() == 3 && args[0] == "commit" && matches!(args[1].as_str(), "-m" | "--message") {
        return validate_git_commit_message(&args[2]);
    }
    Err("Git commit arguments are not allowed".to_string())
}

fn validate_git_branch_args(args: &[String]) -> Result<(), String> {
    match args {
        [command] if command == "branch" => Ok(()),
        [command, flag]
            if command == "branch"
                && matches!(flag.as_str(), "-vv" | "--list" | "--show-current") =>
        {
            Ok(())
        }
        [command, format] if command == "branch" && format == "--format=%(refname:short)" => Ok(()),
        [command, name] if command == "branch" => validate_git_ref_name(name),
        _ => Err("Git branch arguments are not allowed".to_string()),
    }
}

fn validate_git_checkout_args(args: &[String]) -> Result<(), String> {
    match args {
        [command, flag, name] if command == "checkout" && flag == "-b" => {
            validate_git_ref_name(name)
        }
        _ => Err("Git checkout arguments are not allowed".to_string()),
    }
}

fn validate_git_checkpoint_checkout_args(args: &[String]) -> Result<(), String> {
    if args.len() >= 4 && args[0] == "checkout" && args[2] == "--" {
        validate_git_revision(&args[1])?;
        return validate_git_checkpoint_pathspecs(&args[3..]);
    }
    Err("Git checkpoint checkout arguments are not allowed".to_string())
}

fn validate_git_revision_expression(revision: &str) -> Result<(), String> {
    if let Some(base) = revision.strip_suffix("^1") {
        validate_git_revision(base)
    } else {
        validate_git_revision(revision)
    }
}

fn validate_git_rev_parse_args(args: &[String]) -> Result<(), String> {
    match args {
        [command, flag, value]
            if command == "rev-parse" && flag == "--abbrev-ref" && value == "HEAD" =>
        {
            Ok(())
        }
        [command, flag] if command == "rev-parse" && flag == "--is-inside-work-tree" => Ok(()),
        [command, value]
            if command == "rev-parse" && matches!(value.as_str(), "HEAD" | "refs/stash") =>
        {
            Ok(())
        }
        [command, value] if command == "rev-parse" => validate_git_revision_expression(value),
        _ => Err("Git rev-parse arguments are not allowed".to_string()),
    }
}

fn validate_git_checkpoint_rev_parse_args(args: &[String]) -> Result<(), String> {
    if args.len() == 3 && args[0] == "rev-parse" && args[1] == "--verify" && args[2] == "refs/stash"
    {
        return Ok(());
    }
    validate_git_rev_parse_args(args)
}

fn validate_git_update_ref_args(args: &[String]) -> Result<(), String> {
    if args.len() == 4
        && args[0] == "update-ref"
        && args[1] == "refs/stash"
        && validate_git_revision(&args[2]).is_ok()
        && validate_git_revision(&args[3]).is_ok()
    {
        return Ok(());
    }
    if args.len() == 4
        && args[0] == "update-ref"
        && args[1] == "-d"
        && args[2] == "refs/stash"
        && validate_git_revision(&args[3]).is_ok()
    {
        return Ok(());
    }
    Err("Git update-ref arguments are not allowed".to_string())
}

fn validate_git_cat_file_args(args: &[String]) -> Result<(), String> {
    if args.len() == 3 && args[0] == "cat-file" && args[1] == "-e" {
        let object = args[2]
            .strip_suffix("^{commit}")
            .ok_or_else(|| "Git cat-file arguments are not allowed".to_string())?;
        return validate_git_revision(object);
    }
    Err("Git cat-file arguments are not allowed".to_string())
}

fn validate_git_show_args(args: &[String], workspace_root: &Path) -> Result<(), String> {
    if args.len() != 2 || args[0] != "show" {
        return Err("Git show arguments are not allowed".to_string());
    }

    let object_path = args[1]
        .strip_prefix("HEAD:")
        .ok_or_else(|| "Git show arguments are not allowed".to_string())?;
    if object_path.is_empty() || object_path.contains(':') {
        return Err("Git show arguments are not allowed".to_string());
    }
    validate_git_workspace_path(object_path, workspace_root)
}

fn validate_git_log_args(args: &[String]) -> Result<(), String> {
    let recent = [
        "log",
        "--max-count=500",
        "--since=90 days ago",
        "--name-only",
        "--pretty=format:",
    ];
    let churn = ["log", "--max-count=500", "--numstat", "--pretty=format:"];

    if args.iter().map(String::as_str).eq(recent) || args.iter().map(String::as_str).eq(churn) {
        Ok(())
    } else {
        Err("Git log arguments are not allowed".to_string())
    }
}

fn is_checkpoint_exclusion_name(name: &str) -> bool {
    matches!(
        name,
        ".openllm"
            | ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | ".venv"
            | "venv"
            | "__pycache__"
    )
}

fn validate_git_stash_args(args: &[String]) -> Result<(), String> {
    if args.len() == 2 && args[0] == "stash" && args[1] == "create" {
        return Ok(());
    }
    if args.len() == 3 && args[0] == "stash" && args[1] == "create" {
        if args[2].starts_with('-') {
            return Err("Git stash arguments are not allowed".to_string());
        }
        return validate_git_commit_message(&args[2]);
    }

    // Checkpoint creation uses this exact non-destructive snapshot shape. Git
    // stores the snapshot object, but the callers do not expose arbitrary
    // stash options or pathspecs.
    if args.len() >= 7
        && args[0] == "stash"
        && args[1] == "push"
        && args[2] == "--include-untracked"
    {
        let message_index = if args.get(3).map(String::as_str) == Some("--keep-index") {
            5
        } else {
            4
        };
        if args.get(message_index - 1).map(String::as_str) != Some("--message")
            || args.get(message_index + 1).map(String::as_str) != Some("--")
            || args.get(message_index + 2).map(String::as_str) != Some(".")
        {
            return Err("Git stash arguments are not allowed".to_string());
        }
        validate_git_commit_message(&args[message_index])?;
        for exclusion in &args[message_index + 3..] {
            let name = exclusion
                .strip_prefix(":(exclude)")
                .ok_or_else(|| "Git stash arguments are not allowed".to_string())?;
            if !is_checkpoint_exclusion_name(name) {
                return Err("Git stash arguments are not allowed".to_string());
            }
        }
        return Ok(());
    }

    if args.len() == 3
        && args[0] == "stash"
        && args[1] == "apply"
        && validate_git_revision(&args[2]).is_ok()
    {
        return Ok(());
    }
    if args.len() == 4
        && args[0] == "stash"
        && args[1] == "apply"
        && args[2] == "--index"
        && validate_git_revision(&args[3]).is_ok()
    {
        return Ok(());
    }
    if args.len() == 4
        && args[0] == "stash"
        && args[1] == "show"
        && args[2] == "--no-patch"
        && validate_git_revision(&args[3]).is_ok()
    {
        return Ok(());
    }
    if args.len() == 3 && args[0] == "stash" && args[1] == "drop" && args[2] == "stash@{0}" {
        return Ok(());
    }

    Err("Git stash arguments are not allowed".to_string())
}

fn validate_git_checkpoint_pathspecs(pathspecs: &[String]) -> Result<(), String> {
    if pathspecs.first().map(String::as_str) != Some(".") {
        return Err("Git checkout pathspecs are not allowed".to_string());
    }

    for pathspec in &pathspecs[1..] {
        let exclusion = pathspec
            .strip_prefix(":(exclude)")
            .ok_or_else(|| "Git checkout pathspecs are not allowed".to_string())?;
        if !is_checkpoint_exclusion_name(exclusion) {
            return Err("Git checkout pathspecs are not allowed".to_string());
        }
    }

    Ok(())
}

fn validate_git_checkpoint_inspection_args(args: &[String]) -> Result<(), String> {
    if args.len() == 2 && args[0] == "ls-files" && args[1] == "-z" {
        return Ok(());
    }
    if args.len() == 5
        && args[0] == "ls-tree"
        && args[1] == "-r"
        && args[2] == "-z"
        && args[3] == "--name-only"
    {
        return validate_git_revision(&args[4]);
    }
    Err("Git inspection arguments are not allowed".to_string())
}

fn validate_git_checkpoint_mutation_args(
    args: &[String],
    workspace_root: &Path,
) -> Result<(), String> {
    if args.len() == 4 && args[0] == "rm" && args[1] == "-f" && args[2] == "--" {
        return validate_git_workspace_path(&args[3], workspace_root);
    }

    if args.len() >= 4 && args[0] == "clean" && args[1] == "-fd" && (args.len() - 2) % 2 == 0 {
        for pair in args[2..].chunks_exact(2) {
            if pair[0] != "-e" || !is_checkpoint_exclusion_name(&pair[1]) {
                return Err("Git clean arguments are not allowed".to_string());
            }
        }
        return Ok(());
    }

    Err("Git mutation arguments are not allowed".to_string())
}

/// Validate git command arguments to prevent workspace escape and command
/// abuse. Only the command forms used by the coding UI are admitted; in
/// particular, remote operations and destructive repository commands are not.
fn validate_git_args(args: &[String], workspace_root: &Path) -> Result<(), String> {
    let command = args
        .first()
        .ok_or_else(|| "Git command requires an allowlisted subcommand".to_string())?;

    // These are Git global options, parsed before the subcommand. Reject them
    // explicitly so `-C <path>` cannot bypass the fixed current directory.
    if command == "-C"
        || command.starts_with("-C")
        || command == "--work-tree"
        || command.starts_with("--work-tree=")
        || command == "--git-dir"
        || command.starts_with("--git-dir=")
    {
        return Err("Git arguments may not change the working directory".to_string());
    }

    if args.iter().any(|arg| arg.chars().any(char::is_control)) {
        return Err("Git arguments may not contain control characters".to_string());
    }

    match command.as_str() {
        "status" => validate_git_status_args(args),
        "diff" => validate_git_diff_args(args, workspace_root),
        "add" => validate_git_add_args(args, workspace_root),
        "commit" => validate_git_commit_args(args),
        "branch" => validate_git_branch_args(args),
        "checkout" => validate_git_checkout_args(args),
        "rev-parse" => validate_git_rev_parse_args(args),
        "show" => validate_git_show_args(args, workspace_root),
        "log" => validate_git_log_args(args),
        "remote" if args.len() == 3 && args[1] == "get-url" && args[2] == "origin" => Ok(()),
        _ => Err(format!("Git subcommand '{command}' is not allowed")),
    }
}

/// Validate the additional, narrowly-scoped Git forms used only by checkpoint
/// creation/restoration. These mutations are deliberately not part of the
/// generic agent-facing `run_git_command` surface.
fn validate_checkpoint_git_args(args: &[String], workspace_root: &Path) -> Result<(), String> {
    match args.first().map(String::as_str) {
        Some("checkout") => validate_git_checkpoint_checkout_args(args),
        Some("rev-parse") => validate_git_checkpoint_rev_parse_args(args),
        Some("update-ref") => validate_git_update_ref_args(args),
        Some("cat-file") => validate_git_cat_file_args(args),
        Some("stash") => validate_git_stash_args(args),
        Some("ls-files") | Some("ls-tree") => validate_git_checkpoint_inspection_args(args),
        Some("rm") | Some("clean") => validate_git_checkpoint_mutation_args(args, workspace_root),
        _ => validate_git_args(args, workspace_root),
    }
}

/// Run an allowlisted git command in the workspace and return its stdout.
/// Dedicated checkpoint commands handle their fixed git mutations separately.
#[tauri::command]
pub async fn run_git_command(
    workspace_root: String,
    args: Vec<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    validate_git_workspace_root(&workspace_root, &workspace_state)?;
    run_git_command_inner(&workspace_root, &args, Duration::from_secs(60), None).await
}

/// Run one of the fixed Git forms needed to create or restore a checkpoint.
/// Keeping this as a separate command prevents the agent-facing Git API from
/// becoming a general-purpose worktree mutation channel.
#[tauri::command]
pub async fn run_checkpoint_git_command(
    workspace_root: String,
    args: Vec<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    validate_git_workspace_root(&workspace_root, &workspace_state)?;
    run_git_command_inner_with_validator(
        &workspace_root,
        &args,
        Duration::from_secs(60),
        None,
        true,
    )
    .await
}

/// Inner git command runner with configurable timeout. Exposed for tests.
async fn run_git_command_inner(
    workspace_root: &str,
    args: &[String],
    timeout: Duration,
    override_git: Option<&str>,
) -> Result<String, String> {
    run_git_command_inner_with_validator(workspace_root, args, timeout, override_git, false).await
}

async fn run_git_command_inner_with_validator(
    workspace_root: &str,
    args: &[String],
    timeout: Duration,
    override_git: Option<&str>,
    checkpoint: bool,
) -> Result<String, String> {
    reject_parent_dir_in_root(workspace_root)?;
    let policy = Policy::new(workspace_root)?;
    let cwd = policy.workspace_root().to_path_buf();
    if !cwd.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }

    if checkpoint {
        validate_checkpoint_git_args(args, &cwd)?;
    } else {
        validate_git_args(args, &cwd)?;
    }

    let program = override_git.unwrap_or("git");
    let wrapped_args: Vec<String> = args.to_vec();
    let wrapped = crate::sandbox::wrap_child_command(program, &wrapped_args, &cwd)?;
    let mut cmd = tokio::process::Command::new(&wrapped.program);
    cmd.args(&wrapped.args)
        .current_dir(&cwd)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn git: {}", e))?;

    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => {
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!("git {} failed: {}", args.join(" "), stderr));
            }
            Ok(stdout)
        }
        Ok(Err(e)) => Err(format!("Failed to run git: {}", e)),
        Err(_) => Err(format!("git timed out after {}s", timeout.as_secs_f64())),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    pub path: String,
    pub line_number: usize,
    pub line_content: String,
    pub match_start: usize,
    pub match_end: usize,
}

/// Convert an absolute file path into a workspace-relative path with
/// forward-slash separators. Falls back to the original path if it is not
/// inside `root`.
fn relative_path(path: &Path, root: &Path) -> String {
    path.strip_prefix(root)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

fn search_recursive(
    dir: &Path,
    query: &str,
    file_pattern: &str,
    root: &Path,
) -> Result<Vec<SearchResult>, String> {
    let mut results = Vec::new();

    if !dir.is_dir() {
        return Ok(results);
    }

    let entries = std::fs::read_dir(dir).map_err(|e| format!("Failed to read directory: {}", e))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files
        if name.starts_with('.') {
            continue;
        }

        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to get entry type: {}", e))?;

        // Do not follow symlinks during recursive search. A symlink can point
        // outside the workspace and `Path::is_dir` follows it.
        if file_type.is_symlink() {
            continue;
        }

        if file_type.is_dir() {
            // Skip common non-code directories
            if matches!(
                name.as_str(),
                "node_modules"
                    | "target"
                    | "dist"
                    | "build"
                    | ".git"
                    | "__pycache__"
                    | "venv"
                    | ".venv"
            ) {
                continue;
            }
            results.extend(search_recursive(&path, query, file_pattern, root)?);
        } else if file_type.is_file() {
            // Filter by file pattern if provided
            if !file_pattern.is_empty() {
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                if !file_pattern.contains(ext) && !name.contains(file_pattern) {
                    continue;
                }
            }

            // Only search text files (skip binary)
            if let Ok(content) = std::fs::read_to_string(&path) {
                for (line_idx, line) in content.lines().enumerate() {
                    if let Some(pos) = line.find(query) {
                        results.push(SearchResult {
                            path: relative_path(&path, root),
                            line_number: line_idx + 1,
                            line_content: line.to_string(),
                            match_start: pos,
                            match_end: pos + query.len(),
                        });
                    }
                }
            }
        }
    }

    // Sort by path, then line number
    results.sort_by(|a, b| a.path.cmp(&b.path).then(a.line_number.cmp(&b.line_number)));

    // Limit results to prevent context bloat
    results.truncate(100);

    Ok(results)
}

/// Apply a fuzzy search/replace edit
fn apply_fuzzy_edit(original: &str, search: &str, replace: &str) -> Result<String, String> {
    // Strategy 1: Exact match
    if let Some(pos) = original.find(search) {
        let mut result = String::with_capacity(original.len() - search.len() + replace.len());
        result.push_str(&original[..pos]);
        result.push_str(replace);
        result.push_str(&original[pos + search.len()..]);
        return Ok(result);
    }

    // Strategy 2: Whitespace-normalized match
    let normalized_original: String = original.chars().filter(|c| !c.is_whitespace()).collect();
    let normalized_search: String = search.chars().filter(|c| !c.is_whitespace()).collect();

    if let Some(pos) = normalized_original.find(&normalized_search) {
        // Find the corresponding range in the original text
        let ranges = compute_char_ranges(original, pos, normalized_search.len());
        if let Some((start, end)) = ranges {
            let mut result = String::new();
            result.push_str(&original[..start]);
            result.push_str(replace);
            result.push_str(&original[end..]);
            return Ok(result);
        }
    }

    // Strategy 3: Line-by-line fuzzy match using similarity
    let search_lines: Vec<&str> = search.lines().collect();
    if search_lines.is_empty() {
        return Err("Search pattern is empty".to_string());
    }

    let original_lines: Vec<&str> = original.lines().collect();
    let best = find_best_match(&original_lines, &search_lines);

    if best.similarity >= 0.6 {
        let mut result_lines = original_lines.clone();
        // Replace the matched range
        let replace_lines: Vec<&str> = replace.lines().collect();
        result_lines.splice(best.start..best.end, replace_lines);
        return Ok(result_lines.join("\n"));
    }

    Err(format!(
        "Could not find matching code in file. Similarity: {:.0}%",
        best.similarity * 100.0
    ))
}

struct MatchResult {
    start: usize,
    end: usize,
    similarity: f64,
}

fn find_best_match(original_lines: &[&str], search_lines: &[&str]) -> MatchResult {
    let search_len = search_lines.len();
    let original_len = original_lines.len();

    if search_len > original_len {
        return MatchResult {
            start: 0,
            end: 0,
            similarity: 0.0,
        };
    }

    let mut best = MatchResult {
        start: 0,
        end: search_len,
        similarity: 0.0,
    };

    // Sliding window over original lines
    for start in 0..=(original_len - search_len) {
        let end = start + search_len;
        let window = &original_lines[start..end];

        let similarity = compute_similarity(window, search_lines);
        if similarity > best.similarity {
            best = MatchResult {
                start,
                end,
                similarity,
            };
        }
    }

    best
}

fn compute_similarity(a: &[&str], b: &[&str]) -> f64 {
    if a.len() != b.len() {
        return 0.0;
    }

    let mut matching_chars = 0;
    let mut total_chars = 0;

    for (line_a, line_b) in a.iter().zip(b.iter()) {
        let norm_a: String = line_a.chars().filter(|c| !c.is_whitespace()).collect();
        let norm_b: String = line_b.chars().filter(|c| !c.is_whitespace()).collect();

        let max_len = norm_a.len().max(norm_b.len());
        if max_len == 0 {
            continue;
        }

        // Simple character-level comparison
        let common = norm_a
            .chars()
            .zip(norm_b.chars())
            .filter(|(a, b)| a == b)
            .count();

        matching_chars += common;
        total_chars += max_len;
    }

    if total_chars == 0 {
        return 1.0;
    }

    matching_chars as f64 / total_chars as f64
}

/// Compute the byte range in the original string that corresponds to
/// a range in the whitespace-normalized string
fn compute_char_ranges(
    original: &str,
    norm_start: usize,
    norm_len: usize,
) -> Option<(usize, usize)> {
    let mut norm_idx = 0;
    let mut byte_start = None;
    let mut byte_end = None;

    for (byte_pos, ch) in original.char_indices() {
        if ch.is_whitespace() {
            continue;
        }

        if norm_idx == norm_start {
            byte_start = Some(byte_pos);
        }

        norm_idx += 1;

        if norm_idx == norm_start + norm_len {
            byte_end = Some(byte_pos + ch.len_utf8());
            break;
        }
    }

    match (byte_start, byte_end) {
        (Some(s), Some(e)) => Some((s, e)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Regression guard for the Agent-tab save flow: pin → create session →
    /// save message → read back. Every message mutation is workspace-guarded,
    /// so a pin/canonicalization mismatch surfaces as "messages aren't being
    /// saved" in the UI.
    #[test]
    fn agent_session_save_roundtrip_is_workspace_guarded() {
        let root = std::env::temp_dir().join(format!(
            "openllm-agent-flow-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let canonical = root.canonicalize().unwrap();

        let state = crate::policy::WorkspaceState::new();
        state.set(&canonical).unwrap();

        let db = std::env::temp_dir().join(format!("{}.db", uuid::Uuid::new_v4()));
        let conn = open_db_connection(&db).unwrap();
        ensure_agent_tables(std::path::Path::new("/tmp/openllm-test-schema.db"), &conn).unwrap();

        let session = create_agent_session_db(
            &db,
            "qa session".into(),
            "test-model".into(),
            canonical.to_string_lossy().into_owned(),
        )
        .unwrap();

        require_agent_session_workspace(&conn, &session.id, &state).unwrap();

        conn.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, created_at)
             VALUES ('m1', ?1, 'user', 'hello', '2026-01-01T00:00:00Z')",
            rusqlite::params![session.id],
        )
        .unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_messages WHERE session_id = ?1",
                rusqlite::params![session.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);

        // An unpinned workspace must fail closed (never silently save).
        let empty_state = crate::policy::WorkspaceState::new();
        assert!(require_agent_session_workspace(&conn, &session.id, &empty_state).is_err());

        std::fs::remove_dir_all(&root).ok();
        std::fs::remove_file(&db).ok();
    }

    /// The user-facing symptom: sending the first message times out at 15s
    /// ("Creating chat session timed out"). Every agent command re-runs
    /// ensure_agent_tables, which historically included a full anti-join
    /// DELETE over agent_messages plus a workspace-roots migration. On a
    /// mature database that stalls every send/save/list. This loop goes red
    /// when the per-command schema path is slow, green once it is cheap.
    #[test]
    fn agent_commands_stay_fast_on_a_mature_database() {
        let db = std::env::temp_dir().join(format!("openllm-perf-{}.db", uuid::Uuid::new_v4()));
        let conn = open_db_connection(&db).unwrap();
        ensure_agent_tables(std::path::Path::new("/tmp/openllm-test-schema.db"), &conn).unwrap();

        // Simulate a mature workspace: 50 sessions, 200k messages.
        {
            let mut sess = conn.prepare(
                "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at)
                 VALUES (?1, 's', 'm', '/ws', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            ).unwrap();
            for i in 0..50 {
                sess.execute(rusqlite::params![format!("sess-{i}")]).unwrap();
            }
            let mut msg = conn.prepare(
                "INSERT INTO agent_messages (id, session_id, role, content, created_at)
                 VALUES (?1, ?2, 'assistant', 'x', '2026-01-01T00:00:00Z')",
            ).unwrap();
            for i in 0..200_000u64 {
                msg.execute(rusqlite::params![format!("m-{i}"), format!("sess-{}", i % 50)])
                    .unwrap();
            }
        }

        // The exact per-command sequence the send flow executes:
        // list -> create -> save -> get, each opening its own connection and
        // running the schema path.
        // Phase-isolate the schema work so the O(N) component is visible
        // even on fast Linux I/O (the user's Windows box pays 5-20x more).
        let schema_started = std::time::Instant::now();
        for round in 0..3 {
            let c = open_db_connection(&db).unwrap();
            ensure_agent_tables(&db, &c).unwrap();
        }
        let schema_elapsed = schema_started.elapsed();

        let flow_started = std::time::Instant::now();
        for round in 0..3 {
            let _ = list_agent_sessions_db(&db, "/ws".into()).unwrap();
            let _ = list_agent_sessions_db(&db, "/ws".into()).unwrap();
            let session = create_agent_session_db(
                &db,
                format!("perf-{round}"),
                "m".into(),
                "/ws".into(),
            ).unwrap();
            let save_conn = open_db_connection(&db).unwrap();
            ensure_agent_tables(&db, &save_conn).unwrap();
            save_conn.execute(
                "INSERT INTO agent_messages (id, session_id, role, content, created_at)
                 VALUES (?1, ?2, 'user', 'hi', '2026-01-02T00:00:00Z')",
                rusqlite::params![format!("pm-{round}"), session.id]
            ).unwrap();
            let mut stmt = save_conn
                .prepare(
                    "SELECT id, session_id, role, content, tool_calls_json, created_at, attachment_name
                     FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC",
                )
                .unwrap();
            let _rows: Vec<AgentMessageRow> = stmt
                .query_map(rusqlite::params![session.id], |row| {
                    Ok(AgentMessageRow {
                        id: row.get(0)?,
                        session_id: row.get(1)?,
                        role: row.get(2)?,
                        content: row.get(3)?,
                        tool_calls_json: row.get(4)?,
                        created_at: row.get(5)?,
                        attachment_name: row.get(6)?,
                    })
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
        }
        let flow_elapsed = flow_started.elapsed();
        println!(
            "[perf] 3x ensure_agent_tables: {:?} | 3x list+create+save+get: {:?}",
            schema_elapsed, flow_elapsed
        );
        assert!(
            schema_elapsed.as_millis() < 900,
            "ensure_agent_tables took {:?} for 3 opens on a 200k-message database — per-command schema work scales with data size",
            schema_elapsed
        );

        std::fs::remove_file(&db).ok();
    }

    /// The user's machine runs many DB connections concurrently (main state,
    /// license, usage tracking, chat, agent commands). A send must complete
    /// even while other connections hold locks — busy-timeout errors, not
    /// 15s hangs, are the acceptable failure mode under contention.
    #[test]
    fn agent_send_path_survives_concurrent_db_contention() {
        let db = std::env::temp_dir().join(format!("openllm-contend-{}.db", uuid::Uuid::new_v4()));
        {
            let setup = open_db_connection(&db).unwrap();
            ensure_agent_tables(&db, &setup).unwrap();
        }

        // 4 background connections doing interleaved writes (usage/chat-like).
        let db_for_workers = db.clone();
        let workers: Vec<_> = (0..4)
            .map(|w| {
                let db_path = db_for_workers.clone();
                std::thread::spawn(move || {
                    let conn = open_db_connection(&db_path).unwrap();
                    for i in 0..50u64 {
                        conn.execute(
                            "INSERT OR IGNORE INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at)
                             VALUES (?1, 'worker', 'm', '/ws', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                            rusqlite::params![format!("worker-{w}-{i}")],
                        ).unwrap();
                        std::thread::sleep(std::time::Duration::from_millis(2));
                    }
                })
            })
            .collect();

        // Meanwhile the send path runs: create + save, 5 times.
        let started = std::time::Instant::now();
        for round in 0..5 {
            let t0 = std::time::Instant::now();
            let session = create_agent_session_db(
                &db,
                format!("contend-{round}"),
                "m".into(),
                "/ws".into(),
            ).unwrap();
            let save_conn = open_db_connection(&db).unwrap();
            save_conn.execute(
                "INSERT INTO agent_messages (id, session_id, role, content, created_at)
                 VALUES (?1, ?2, 'user', 'hi', '2026-01-02T00:00:00Z')",
                rusqlite::params![format!("cm-{round}"), session.id],
            ).unwrap();
            let elapsed = t0.elapsed();
            assert!(
                elapsed.as_millis() < 1_500,
                "send round {round} took {elapsed:?} under concurrent contention",
            );
        }
        for w in workers {
            w.join().unwrap();
        }
        println!("[perf] 5 contended send rounds in {:?}", started.elapsed());

        std::fs::remove_file(&db).ok();
    }

    #[test]
    fn test_exact_match() {
        let original = "fn main() {\n    println!(\"hello\");\n}";
        let search = "println!(\"hello\")";
        let replace = "println!(\"world\")";
        let result = apply_fuzzy_edit(original, search, replace).unwrap();
        assert!(result.contains("world"));
        assert!(!result.contains("hello"));
    }

    #[test]
    fn test_whitespace_normalized_match() {
        let original = "fn main() {\n    println!(\"hello\");\n}";
        let search = "println! ( \"hello\" ) ;";
        let replace = "println!(\"world\")";
        let result = apply_fuzzy_edit(original, search, replace).unwrap();
        assert!(result.contains("world"));
    }

    #[test]
    fn test_no_match() {
        let original = "fn main() {\n    println!(\"hello\");\n}";
        let search = "this does not exist";
        let replace = "something";
        let result = apply_fuzzy_edit(original, search, replace);
        assert!(result.is_err());
    }

    #[test]
    fn test_list_files_sorting() {
        // Directories should come before files
        let node_dir = FileNode {
            name: "zzz_dir".to_string(),
            path: "/zzz_dir".to_string(),
            node_type: "directory".to_string(),
            children: None,
        };
        let node_file = FileNode {
            name: "aaa_file".to_string(),
            path: "/aaa_file".to_string(),
            node_type: "file".to_string(),
            children: None,
        };
        let mut nodes = vec![node_file.clone(), node_dir.clone()];
        nodes.sort_by(|a, b| match (a.node_type.as_str(), b.node_type.as_str()) {
            ("directory", "file") => std::cmp::Ordering::Less,
            ("file", "directory") => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });
        assert_eq!(nodes[0].node_type, "directory");
    }

    #[cfg(unix)]
    #[test]
    fn normalize_workspace_root_preserves_posix_case_and_backslashes() {
        assert_eq!(
            normalize_workspace_root("/Work/Foo\\bar///"),
            "/Work/Foo\\bar"
        );
        assert_eq!(normalize_workspace_root("/"), "/");
    }

    #[cfg(windows)]
    #[test]
    fn normalize_workspace_root_case_folds_windows_only() {
        assert_eq!(
            normalize_workspace_root(r#"C:\Users\Foo\Project\"#),
            "c:/users/foo/project"
        );
        assert_eq!(normalize_workspace_root(r#"C:\"#), "c:/");
    }

    #[cfg(unix)]
    #[test]
    fn workspace_root_migration_keeps_case_distinct_posix_projects() {
        let db = tempfile::NamedTempFile::new().unwrap();
        ensure_schema_db(db.path()).unwrap();
        let conn = Connection::open(db.path()).unwrap();
        conn.execute(
            "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1, ?2, ?3)",
            rusqlite::params!["/Work/Foo", "upper", "2026-01-01T00:00:00Z"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1, ?2, ?3)",
            rusqlite::params!["/Work/foo", "lower", "2026-01-02T00:00:00Z"],
        )
        .unwrap();
        drop(conn);

        ensure_schema_db(db.path()).unwrap();
        let projects = list_projects_db(db.path()).unwrap();
        let roots: std::collections::HashSet<_> = projects
            .iter()
            .map(|project| project.workspace_root.as_str())
            .collect();
        assert_eq!(projects.len(), 2);
        assert!(roots.contains("/Work/Foo"));
        assert!(roots.contains("/Work/foo"));
    }

    #[test]
    fn workspace_root_guard_rejects_a_second_git_root() {
        let allowed = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let state = WorkspaceState::new();
        state.set(allowed.path()).unwrap();

        assert!(validate_git_workspace_root(outside.path().to_str().unwrap(), &state,).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn safe_git_staging_excludes_openllm_runtime_data() {
        use std::process::Command;

        let workspace = tempfile::tempdir().unwrap();
        let root = workspace.path();
        Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(root)
            .status()
            .unwrap();
        std::fs::create_dir_all(root.join(".openllm/audit")).unwrap();
        std::fs::write(root.join(".openllm/audit/secrets"), "do not stage").unwrap();
        std::fs::write(root.join("safe.txt"), "safe").unwrap();

        stage_safe_workspace(root).unwrap();
        let status = Command::new("git")
            .args(["diff", "--cached", "--name-only"])
            .current_dir(root)
            .output()
            .unwrap();
        let staged = String::from_utf8_lossy(&status.stdout);
        assert!(staged.lines().any(|path| path == "safe.txt"));
        assert!(!staged.lines().any(|path| path.starts_with(".openllm")));

        Command::new("git")
            .args(["add", ".openllm/audit/secrets"])
            .current_dir(root)
            .status()
            .unwrap();
        let error = stage_safe_workspace(root).unwrap_err();
        assert!(error.contains(".openllm"));
    }

    #[test]
    fn agent_tool_schemas_includes_semantic_search() {
        let schemas = agent_tool_schemas();
        let names: Vec<String> = schemas
            .iter()
            .filter_map(|s| s.get("function").and_then(|f| f.get("name")).and_then(|n| n.as_str()).map(String::from))
            .collect();
        assert!(names.contains(&"semantic_search".to_string()), "agent_tool_schemas() should include semantic_search");
    }
}

// ─── Audit helpers ───

/// Log a workspace file access event for Team/Enterprise tiers.
///
/// The helper resolves the canonical app database path from the app handle,
/// so file-operation commands do not need to accept an extra `db_path`
/// argument from the frontend.
fn log_file_access(
    app_handle: &tauri::AppHandle,
    path: &str,
    action: &str,
    size: Option<usize>,
) {
    let db_path = match app_handle.path().app_data_dir() {
        Ok(dir) => dir.join("openllm_studio.db"),
        Err(_) => return,
    };
    let details = serde_json::json!({
        "path": path,
        "action": action,
        "size": size,
    })
    .to_string();
    log_audit_event_at_path(
        &db_path,
        "file_access",
        AuditSeverity::Info,
        None,
        None,
        None,
        &details,
    );
}

    #[test]
    fn validate_path_rejects_parent_dir_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let result = validate_path("../escape.txt", root.to_str().unwrap());
        assert!(
            result.is_err(),
            "expected parent-directory traversal to be rejected"
        );
    }

    #[test]
    fn validate_path_for_write_rejects_parent_dir() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let result = validate_path_for_write("../escape.txt", root.to_str().unwrap());
        assert!(
            result.is_err(),
            "expected parent-directory traversal to be rejected"
        );
    }

    #[test]
    fn validate_path_for_write_rejects_nested_parent_dir() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let result = validate_path_for_write("foo/../../escape.txt", root.to_str().unwrap());
        assert!(
            result.is_err(),
            "expected nested parent-directory traversal to be rejected"
        );
    }

    #[test]
    fn validate_path_for_write_allows_normal_new_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        let result = validate_path_for_write("src/main.rs", root.to_str().unwrap()).unwrap();
        assert_eq!(result, root.join("src").join("main.rs"));
    }

    #[test]
    fn validate_path_for_write_rejects_absolute_outside() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_path = outside.path().join("escape.txt");
        let result =
            validate_path_for_write(outside_path.to_str().unwrap(), root.to_str().unwrap());
        assert!(
            result.is_err(),
            "expected absolute path outside workspace to be rejected"
        );
    }

    #[test]
    fn validate_path_for_write_allows_absolute_inside() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let inside = root.join("new.txt");
        let result =
            validate_path_for_write(inside.to_str().unwrap(), root.to_str().unwrap()).unwrap();
        assert_eq!(result, inside);
    }

    #[test]
    #[cfg(unix)]
    fn validate_path_for_write_rejects_symlink_ancestor_escape() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_path = outside.path().canonicalize().unwrap();

        // Create a symlink inside the workspace that points outside it.
        let link_path = root.join("escape_link");
        symlink(&outside_path, &link_path).unwrap();

        // Writing through the symlink should resolve outside the workspace and be rejected.
        let result = validate_path_for_write("escape_link/inside.txt", root.to_str().unwrap());
        assert!(result.is_err(), "expected symlink escape to be rejected");
    }

    /// Regression tests verifying that raw Tauri invokes cannot use
    /// write/delete/rename/git commands to escape the workspace root.
    mod coding_commands_policy {
        use super::*;

        #[tokio::test]
        async fn write_workspace_file_outside_root_is_rejected() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let outside_file = outside.path().join("escape.txt");

            let result = write_workspace_file_inner(
                outside_file.to_str().unwrap().to_string(),
                "pwned".to_string(),
                workspace_root.to_str().unwrap().to_string(),
            )
            .await;

            assert!(
                result.is_err(),
                "expected writing outside workspace to be rejected"
            );
            assert!(
                !outside_file.exists(),
                "outside file must not have been created"
            );
        }

        #[tokio::test]
        async fn delete_workspace_path_outside_root_is_rejected() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let outside_file = outside.path().join("victim.txt");
            std::fs::write(&outside_file, "delete me").unwrap();

            let result = delete_workspace_path_inner(
                outside_file.to_str().unwrap().to_string(),
                workspace_root.to_str().unwrap().to_string(),
            )
            .await;

            assert!(
                result.is_err(),
                "expected deleting outside workspace to be rejected"
            );
            assert!(
                outside_file.exists(),
                "outside file must not have been deleted"
            );
        }

        #[tokio::test]
        async fn rename_workspace_path_destination_outside_root_is_rejected() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let src = workspace_root.join("inside.txt");
            std::fs::write(&src, "content").unwrap();
            let outside = tempfile::tempdir().unwrap();
            let dst = outside.path().join("escaped.txt");

            let result = rename_workspace_path_inner(
                src.to_str().unwrap().to_string(),
                dst.to_str().unwrap().to_string(),
                workspace_root.to_str().unwrap().to_string(),
            )
            .await;

            assert!(
                result.is_err(),
                "expected rename outside workspace to be rejected"
            );
            assert!(src.exists(), "source file must remain");
            assert!(!dst.exists(), "destination file must not have been created");
        }

        #[tokio::test]
        async fn run_git_command_outside_workspace_root_is_rejected() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let outside_dir = outside.path().canonicalize().unwrap();

            let result = run_git_command_inner(
                workspace_root.to_str().unwrap(),
                &[
                    "-C".to_string(),
                    outside_dir.to_str().unwrap().to_string(),
                    "status".to_string(),
                ],
                Duration::from_secs(1),
                None,
            )
            .await;

            assert!(
                result.is_err(),
                "expected git -C escape outside workspace to be rejected"
            );
        }
    }

    /// Regression tests for `run_git_command` timeout and workspace-escape
    /// argument filtering.
    mod git_command_safety {
        use super::*;

        #[tokio::test]
        async fn rejects_dash_c_outside() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let outside_dir = outside.path().canonicalize().unwrap();

            let result = run_git_command_inner(
                workspace_root.to_str().unwrap(),
                &[
                    "-C".to_string(),
                    outside_dir.to_str().unwrap().to_string(),
                    "status".to_string(),
                ],
                Duration::from_secs(1),
                None,
            )
            .await;

            assert!(result.is_err(), "expected git -C escape to be rejected");
            assert!(
                result
                    .unwrap_err()
                    .to_lowercase()
                    .contains("working directory"),
                "expected working-directory error message"
            );
        }

        #[tokio::test]
        async fn rejects_git_dir() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();

            let result = run_git_command_inner(
                workspace_root.to_str().unwrap(),
                &["--git-dir=/tmp/evil".to_string(), "status".to_string()],
                Duration::from_secs(1),
                None,
            )
            .await;

            assert!(result.is_err(), "expected git --git-dir to be rejected");
            assert!(
                result
                    .unwrap_err()
                    .to_lowercase()
                    .contains("working directory"),
                "expected working-directory error message"
            );
        }

        fn git_args(args: &[&str]) -> Vec<String> {
            args.iter().map(|arg| (*arg).to_string()).collect()
        }

        #[test]
        fn allows_existing_git_command_forms() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();

            let allowed = [
                &["status"][..],
                &["status", "--porcelain=v1", "-b"][..],
                &["diff"][..],
                &["diff", "--shortstat"][..],
                &["diff", "src/main.rs"][..],
                &["add", "--", "src/main.rs"][..],
                &["add", "--", "-dash.txt"][..],
                &["commit", "-m", "update workspace"][..],
                &["branch"][..],
                &["branch", "-vv"][..],
                &["branch", "--format=%(refname:short)"][..],
                &["branch", "feature/ui-123"][..],
                &["checkout", "-b", "feature/ui-123"][..],
                &["rev-parse", "--abbrev-ref", "HEAD"][..],
                &["rev-parse", "--is-inside-work-tree"][..],
                &["rev-parse", "HEAD"][..],
                &["rev-parse", "refs/stash"][..],
                &["rev-parse", "0123456789abcdef0123456789abcdef01234567^1"][..],
                &["show", "HEAD:src/main.rs"][..],
                &[
                    "log",
                    "--max-count=500",
                    "--since=90 days ago",
                    "--name-only",
                    "--pretty=format:",
                ][..],
                &["log", "--max-count=500", "--numstat", "--pretty=format:"][..],
                &["remote", "get-url", "origin"][..],
            ];

            for args in allowed {
                assert!(
                    validate_git_args(&git_args(args), &workspace_root).is_ok(),
                    "expected git args to be allowed: {args:?}"
                );
            }

            assert!(validate_checkpoint_git_args(
                &git_args(&[
                    "checkout",
                    "0123456789abcdef0123456789abcdef01234567",
                    "--",
                    ".",
                    ":(exclude).openllm",
                    ":(exclude).git",
                    ":(exclude)node_modules",
                ]),
                &workspace_root,
            )
            .is_ok());
            assert!(validate_checkpoint_git_args(
                &git_args(&[
                    "update-ref",
                    "refs/stash",
                    "0123456789abcdef0123456789abcdef01234567",
                    "abcdef0123456789abcdef0123456789abcdef01",
                ]),
                &workspace_root,
            )
            .is_ok());
            assert!(validate_checkpoint_git_args(
                &git_args(&[
                    "update-ref",
                    "-d",
                    "refs/stash",
                    "0123456789abcdef0123456789abcdef01234567",
                ]),
                &workspace_root,
            )
            .is_ok());
            assert!(validate_checkpoint_git_args(
                &git_args(&[
                    "stash",
                    "push",
                    "--include-untracked",
                    "--message",
                    "safety snapshot",
                    "--",
                    ".",
                    ":(exclude).openllm",
                ]),
                &workspace_root,
            )
            .is_ok());
        }

        #[test]
        fn rejects_unapproved_git_subcommands() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();

            for subcommand in [
                "clean", "clone", "config", "fetch", "init", "merge", "pull", "push", "rebase",
                "reset", "restore", "rm", "tag",
            ] {
                let result = validate_git_args(&git_args(&[subcommand]), &workspace_root);
                assert!(result.is_err(), "expected {subcommand:?} to be rejected");
            }
        }

        #[test]
        fn rejects_unsafe_git_flags_and_argument_shapes() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();

            for args in [
                &["--exec-path", "status"][..],
                &["-c", "core.hooksPath=/tmp", "status"][..],
                &["status", "--ignored"][..],
                &["diff", "--no-ext-diff"][..],
                &["commit", "--no-verify"][..],
                &["branch", "-D", "main"][..],
                &["checkout", "--orphan", "untrusted"][..],
                &[
                    "checkout",
                    "0123456789abcdef0123456789abcdef01234567",
                    "--",
                    ".",
                ][..],
                &["log", "--all"][..],
                &["stash", "pop"][..],
                &["clean", "-fd"][..],
                &["clean", "-fd", "-e", "/tmp/outside"][..],
                &["rm", "-f", "--", "../outside.txt"][..],
                &[
                    "stash",
                    "push",
                    "--include-untracked",
                    "--keep-index",
                    "--message",
                    "checkpoint",
                    "--",
                    "../outside",
                ][..],
                &["stash", "apply", "stash@{0}"][..],
                &["ls-tree", "-r", "-z", "--name-only", "HEAD"][..],
                &["stash", "show", "--no-patch", "stash@{0}"][..],
                &[
                    "update-ref",
                    "refs/heads/main",
                    "0123456789abcdef0123456789abcdef01234567",
                    "abcdef0123456789abcdef0123456789abcdef01",
                ][..],
                &["rev-parse", "main"][..],
                &["rev-parse", "--show-toplevel"][..],
                &["rev-parse", "0123456789abcdef^3"][..],
                &["add", "-A"][..],
                &["add", "--", ":(exclude)secret.txt"][..],
                &["add", "--", "../outside.txt"][..],
                &["diff", "../outside.txt"][..],
                &["show", "HEAD:../outside.txt"][..],
                &["branch", "feature;touch"][..],
                &[
                    "checkout",
                    "0123456789abcdef0123456789abcdef01234567",
                    "--",
                    ".",
                    ":(exclude)unapproved",
                ][..],
            ] {
                assert!(
                    validate_git_args(&git_args(args), &workspace_root).is_err(),
                    "expected unsafe git args to be rejected: {args:?}"
                );
            }
        }

        #[test]
        #[cfg(unix)]
        fn rejects_git_path_through_symlinked_ancestor() {
            use std::os::unix::fs::symlink;

            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            symlink(outside.path(), workspace_root.join("outside-link")).unwrap();

            let result = validate_git_args(
                &git_args(&["diff", "outside-link/file.rs"]),
                &workspace_root,
            );
            assert!(
                result.is_err(),
                "expected symlinked Git path to be rejected"
            );
        }

        #[tokio::test]
        async fn checkpoint_rejects_control_character_message() {
            let workspace = tempfile::tempdir().unwrap();
            let result = git_checkpoint_inner(
                workspace.path().to_string_lossy().to_string(),
                "checkpoint\n--allow-empty".to_string(),
            )
            .await;

            assert!(result.is_err());
            assert!(
                result.unwrap_err().contains("commit message is invalid"),
                "expected checkpoint message validation error"
            );
        }

        #[tokio::test]
        async fn rejects_parent_dir_in_arg() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();

            let result = run_git_command_inner(
                workspace_root.to_str().unwrap(),
                &["add".to_string(), "../evil.txt".to_string()],
                Duration::from_secs(1),
                None,
            )
            .await;

            assert!(
                result.is_err(),
                "expected parent-dir traversal to be rejected"
            );
            assert!(
                result.unwrap_err().to_lowercase().contains("traversal"),
                "expected traversal error message"
            );
        }

        #[tokio::test]
        async fn rejects_absolute_outside_arg() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let outside_file = outside.path().join("evil.txt");

            let result = run_git_command_inner(
                workspace_root.to_str().unwrap(),
                &[
                    "add".to_string(),
                    outside_file.to_str().unwrap().to_string(),
                ],
                Duration::from_secs(1),
                None,
            )
            .await;

            assert!(
                result.is_err(),
                "expected absolute outside path to be rejected"
            );
            assert!(
                result
                    .unwrap_err()
                    .to_lowercase()
                    .contains("outside workspace"),
                "expected outside-workspace error message"
            );
        }

        #[tokio::test]
        async fn times_out_long_running_command() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;

                let workspace = tempfile::tempdir().unwrap();
                let workspace_root = workspace.path().canonicalize().unwrap();

                // Mock git that sleeps forever so we can verify the timeout path.
                let mock_git = workspace_root.join("git");
                std::fs::write(&mock_git, "#!/bin/sh\nexec sleep 3600\n").unwrap();
                let mut perms = std::fs::metadata(&mock_git).unwrap().permissions();
                perms.set_mode(0o755);
                std::fs::set_permissions(&mock_git, perms).unwrap();

                let start = std::time::Instant::now();
                let result = run_git_command_inner(
                    workspace_root.to_str().unwrap(),
                    &["status".to_string()],
                    Duration::from_millis(500),
                    Some(mock_git.to_str().unwrap()),
                )
                .await;
                let elapsed = start.elapsed();

                assert!(result.is_err(), "expected git to time out");
                assert!(
                    result.unwrap_err().to_lowercase().contains("timed out"),
                    "expected timeout error message"
                );
                assert!(
                    elapsed < Duration::from_secs(3),
                    "timeout took too long: {:?}",
                    elapsed
                );
            }
        }
    }

    #[tokio::test]
    async fn linter_timeout() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();

            let file_path = workspace_root.join("test.py");
            std::fs::write(&file_path, "x = 1\n").unwrap();

            // Mock linter that sleeps forever so we can verify the timeout path.
            let mock_linter = workspace_root.join("sleepy_linter");
            std::fs::write(&mock_linter, "#!/bin/sh\nexec sleep 3600\n").unwrap();
            let mut perms = std::fs::metadata(&mock_linter).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&mock_linter, perms).unwrap();

            let start = std::time::Instant::now();
            let result = run_linter_inner(
                "test.py",
                workspace_root.to_str().unwrap(),
                Duration::from_millis(500),
                Some(mock_linter.to_str().unwrap()),
            )
            .await;
            let elapsed = start.elapsed();

            assert!(result.is_err(), "expected linter to time out");
            assert!(
                result.unwrap_err().to_lowercase().contains("timed out"),
                "expected timeout error message"
            );
            assert!(
                elapsed < Duration::from_secs(3),
                "timeout took too long: {:?}",
                elapsed
            );
        }
    }

    #[tokio::test]
    async fn run_linter_rejects_path_outside_workspace() {
        let workspace = tempfile::tempdir().unwrap();
        let workspace_root = workspace.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_file = outside.path().join("evil.py");
        std::fs::write(&outside_file, "x = 1\n").unwrap();

        let result = run_linter_inner(
            outside_file.to_str().unwrap(),
            workspace_root.to_str().unwrap(),
            Duration::from_secs(1),
            None,
        )
        .await;

        assert!(result.is_err(), "expected outside path to be rejected");
    }

mod search_code_relative {
    use super::*;

    #[tokio::test]
    async fn search_code_returns_relative_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src").join("main.rs"), "fn hello() {}\n").unwrap();
        std::fs::write(root.join("lib.rs"), "fn hello() {}\n").unwrap();

        let results = search_code_inner(
            "hello".to_string(),
            root.to_str().unwrap().to_string(),
            None,
        )
        .await
        .unwrap();

        assert_eq!(results.len(), 2, "expected two matches");
        for r in results {
            assert!(
                !r.path.starts_with('/'),
                "path must be relative, got {}",
                r.path
            );
            assert!(
                r.path == "src/main.rs" || r.path == "lib.rs",
                "unexpected relative path {}",
                r.path
            );
        }
    }

    #[tokio::test]
    async fn search_code_does_not_leak_absolute_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.rs"), "fn secret() {}\n").unwrap();

        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src").join("main.rs"), "fn visible() {}\n").unwrap();

        let outside_matches = search_code_inner(
            "secret".to_string(),
            root.to_str().unwrap().to_string(),
            None,
        )
        .await
        .unwrap();
        assert!(
            outside_matches.is_empty(),
            "should not find files outside the workspace"
        );

        let visible = search_code_inner(
            "visible".to_string(),
            root.to_str().unwrap().to_string(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(visible.len(), 1);
        assert!(
            !visible[0].path.contains(outside.path().to_str().unwrap()),
            "result must not include the outside workspace path"
        );
        assert!(
            !visible[0].path.starts_with('/'),
            "result must be a relative path, got {}",
            visible[0].path
        );
        assert_eq!(visible[0].path, "src/main.rs");
    }
}

// ─── Permissions ───

#[tauri::command]
pub async fn load_permissions(
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<std::collections::HashMap<String, String>, String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    crate::permissions::load_permissions(root.to_string_lossy().as_ref())
}

#[tauri::command]
pub async fn save_permission(
    workspace_root: String,
    tool_name: String,
    permission: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.require_workspace(&workspace_root)?;
    crate::permissions::save_permission(root.to_string_lossy().as_ref(), tool_name, permission)
}

/// Log a message from the frontend agent to the terminal (dev mode).
/// This bridges React console.log → Rust println so agent steps appear
/// in the `npm run tauri dev` terminal output.
#[tauri::command]
pub fn agent_log(message: String) {
    println!("[AGENT] {}", message);
}
