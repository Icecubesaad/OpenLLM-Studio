use crate::policy::Policy;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use tauri::Emitter;
use rusqlite::Connection;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Cached canonicalized workspace root. Re-canonicalizing on every validate_path
/// call causes intermittent "Path is outside workspace root" errors on Windows
/// when OneDrive or path casing causes canonicalize() to return a different
/// path than what the frontend sent. The root is set once when the workspace
/// is opened and reused for all subsequent validations.
static CACHED_ROOT: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Set the cached canonicalized workspace root. Called when the workspace is
/// opened or changed. After this, validate_path uses the cached root instead
/// of re-canonicalizing on every call.
pub fn set_cached_workspace_root(root: &Path) {
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut cache = CACHED_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    *cache = Some(canonical);
}

/// Get the cached canonicalized workspace root, or canonicalize the given
/// root if no cache is set yet (first-call fallback).
fn get_cached_root(workspace_root: &str) -> PathBuf {
    let cache = CACHED_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(ref cached) = *cache {
        // Verify the cached root is still valid for this workspace_root.
        // On Windows, compare case-insensitively.
        #[cfg(target_os = "windows")]
        {
            let cached_str = cached.to_string_lossy().to_lowercase();
            let root_str = PathBuf::from(workspace_root)
                .canonicalize()
                .map(|p| p.to_string_lossy().to_lowercase())
                .unwrap_or_else(|_| workspace_root.to_lowercase());
            if cached_str == root_str || root_str.starts_with(&cached_str) || cached_str.starts_with(&root_str) {
                return cached.clone();
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            return cached.clone();
        }
    }
    drop(cache);
    // Fallback: canonicalize now and cache for next time.
    let canonical = PathBuf::from(workspace_root)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(workspace_root));
    let mut cache = CACHED_ROOT.lock().unwrap_or_else(|e| e.into_inner());
    *cache = Some(canonical.clone());
    canonical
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
            // Windows paths are case-insensitive — compare case-insensitively so
            // a lowercase-normalized workspace root still matches a mixed-case
            // canonical path (e.g. normalize_workspace_root lowercases the whole
            // path, but canonicalize returns C:\Users...).
            let starts_inside = {
                let root_norm = root_with_sep.to_string_lossy().to_lowercase();
                let resolved_norm = resolved_plain.to_string_lossy().to_lowercase();
                resolved_plain == root_plain || resolved_norm.starts_with(&root_norm)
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
    // Windows paths are case-insensitive: compare lowercased so a
    // normalize_workspace_root'd lowercase root matches a mixed-case canonical
    // path (canonicalize returns C:\Users... on Windows).
    let inside = {
        let root_norm = root_with_sep.to_string_lossy().to_lowercase();
        let canonical_norm = canonical.to_string_lossy().to_lowercase();
        canonical == root || canonical_norm.starts_with(&root_norm)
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

    // If the file already exists, canonicalize directly.
    if resolved.exists() {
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
        if ancestor.exists() {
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
pub async fn open_folder_dialog(
    app_handle: tauri::AppHandle,
) -> Result<Option<String>, String> {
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
pub async fn open_file_dialog(
    app_handle: tauri::AppHandle,
) -> Result<Option<String>, String> {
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
    path: String,
    workspace_root: String,
) -> Result<String, String> {
    let _ = require_workspace_scope(&workspace_root, &path)?;
    let validated = validate_path(&path, &workspace_root)?;

    if !validated.is_file() {
        return Err(format!("Path is not a file: {}", validated.display()));
    }

    // SEC: sandbox scope check on the resolved (post-symlink) path.
    // No-op unless sandbox_apply was called with a pinned workspace root.
    let _ = crate::sandbox::validate_path(&validated, false)?;

    tokio::fs::read_to_string(&validated)
        .await
        .map_err(|e| format!("Failed to read file: {}", e))
}

/// Write content to a file (file may or may not exist yet)
#[tauri::command]
pub async fn write_workspace_file(
    path: String,
    content: String,
    workspace_root: String,
) -> Result<(), String> {
    let _ = require_workspace_scope(&workspace_root, &path)?;
    let validated = validate_path_for_write(&path, &workspace_root)?;

    // Ensure parent directory exists
    if let Some(parent) = validated.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create directory: {}", e))?;
    }

    // SEC: sandbox write-scope check on the resolved path.
    let _ = crate::sandbox::validate_path(&validated, true)?;

    tokio::fs::write(&validated, content)
        .await
        .map_err(|e| format!("Failed to write file: {}", e))
}

/// List files and directories at a given path
#[tauri::command]
pub async fn list_workspace_files(
    dir: String,
    workspace_root: String,
) -> Result<Vec<FileNode>, String> {
    let _ = require_workspace_scope(&workspace_root, &dir)?;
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
        let name = entry
            .file_name()
            .to_string_lossy()
            .to_string();

        // Skip hidden files/dirs (starting with .)
        if name.starts_with('.') {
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
    nodes.sort_by(|a, b| {
        match (a.node_type.as_str(), b.node_type.as_str()) {
            ("directory", "file") => std::cmp::Ordering::Less,
            ("file", "directory") => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        }
    });

    Ok(nodes)
}

/// Apply a search/replace diff to a file with fuzzy matching
#[tauri::command]
pub async fn apply_diff(
    path: String,
    search: String,
    replace: String,
    workspace_root: String,
) -> Result<String, String> {
    let _ = require_workspace_scope(&workspace_root, &path)?;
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

    Ok(new_content)
}

/// Create a directory (and any parent directories) within the workspace
#[tauri::command]
pub async fn create_workspace_directory(
    path: String,
    workspace_root: String,
) -> Result<(), String> {
    let _ = require_workspace_scope(&workspace_root, &path)?;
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
) -> Result<(), String> {
    let _ = require_workspace_scope(&workspace_root, &path)?;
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
            .map_err(|e| format!("Failed to delete directory: {}", e))
    } else if validated.is_file() {
        tokio::fs::remove_file(&validated)
            .await
            .map_err(|e| format!("Failed to delete file: {}", e))
    } else {
        Err(format!("Path does not exist: {}", validated.display()))
    }
}

/// Rename or move a file/directory within the workspace
#[tauri::command]
pub async fn rename_workspace_path(
    old_path: String,
    new_path: String,
    workspace_root: String,
) -> Result<(), String> {
    let _ = require_workspace_scope(&workspace_root, &old_path)?;
    let _ = require_workspace_scope(&workspace_root, &new_path)?;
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
        .map_err(|e| format!("Failed to rename: {}", e))
}

/// Duplicate a file or directory within the workspace.
/// The new path must not already exist.
#[tauri::command]
pub async fn duplicate_workspace_path(
    path: String,
    workspace_root: String,
) -> Result<String, String> {
    let _ = require_workspace_scope(&workspace_root, &path)?;
    let validated = validate_path(&path, &workspace_root)?;

    let mut counter = 1;
    let duplicate_path = loop {
        let new_path = if validated.is_file() {
            let parent = validated.parent().unwrap_or_else(|| Path::new(""));
            let stem = validated.file_stem().and_then(|s| s.to_str()).unwrap_or("copy");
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
            let name = validated.file_name().and_then(|s| s.to_str()).unwrap_or("copy");
            let suffix = if counter == 1 {
                "-copy".to_string()
            } else {
                format!("-copy{}", counter)
            };
            parent.join(format!("{}{}", name, suffix))
        };

        if !new_path.exists() {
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
    let _ = crate::sandbox::validate_path(&duplicate_path, true)?;

    if validated.is_file() {
        tokio::fs::copy(&validated, &duplicate_path)
            .await
            .map_err(|e| format!("Failed to duplicate file: {}", e))?;
    } else if validated.is_dir() {
        copy_dir(&validated, &duplicate_path).await?;
    } else {
        return Err("Path is not a file or directory".to_string());
    }

    Ok(duplicate_path.to_string_lossy().to_string())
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
        if file_type.is_dir() {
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
                && m.tool_calls.as_ref().map(|c| !c.is_empty()).unwrap_or(false)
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

    // Local models: honor Settings → Optimization (num_ctx, GPU, flash attn, …).
    // Cloud models: best-effort per-model window (provider still enforces real limits).
    // BE-02: do not silently swallow DB errors — log + one-time frontend toast.
    let db_settings = match rusqlite::Connection::open(db_path.as_path()) {
        Ok(conn) => match crate::db::get_optimization_settings(&conn) {
            Ok(settings) => Some(settings),
            Err(e) => {
                tracing::warn!("[coding_agent_chat] Failed to load optimization settings: {}", e);
                eprintln!("[coding_agent_chat] Failed to load optimization settings: {}", e);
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
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                    }
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(obj) = delta_val.as_object_mut() {
                        if let Some(ref sid) = stream_id_delta {
                            obj.insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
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
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                    }
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_openai {
        let key = api_key.ok_or_else(|| "OpenAI API key is required. Set it in Settings > AI Providers.".to_string())?;
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_openai_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                    }
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_claude {
        let key = api_key.ok_or_else(|| "Claude API key is required. Set it in Settings > AI Providers.".to_string())?;
        let stream_id_tc = stream_id.clone();
        let stream_id_delta = stream_id.clone();
        runtime_manager
            .stream_claude_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                    }
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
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
                move |token| {
                    token_count += 1;
                    let mut token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    if let Some(ref sid) = stream_id_tc {
                        token_event.as_object_mut().unwrap().insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                    }
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                move |delta| {
                    let mut delta_val = serde_json::to_value(&delta).unwrap();
                    if let Some(ref sid) = stream_id_delta {
                        if let Some(obj) = delta_val.as_object_mut() {
                            obj.insert("stream_id".to_string(), serde_json::Value::String(sid.clone()));
                        }
                    }
                    app_handle_tc
                        .emit("chat-tool-delta", &delta_val)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    };

    // Record usage metrics for per-member tracking
    if let Some(metrics) = &result.metrics {
        let provider_str = if provider == "openrouter" || provider == "openai" || provider == "claude" || provider == "ninerouter" { Some(provider.to_string()) } else { Some("local".to_string()) };
        let user_id = rusqlite::Connection::open(db_path.as_path()).ok()
            .and_then(|conn| {
                let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
                conn.query_row("SELECT email FROM user_profile ORDER BY id DESC LIMIT 1", [], |row| row.get::<_, String>(0)).ok()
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
) -> Result<Vec<LintIssue>, String> {
    run_linter_inner(&path, &workspace_root, Duration::from_secs(60), None).await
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
            let output = run_linter_command(
                program,
                &["-m", "py_compile", file_arg],
                &cwd,
                timeout,
            )
            .await?;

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
            let output = run_linter_command(
                program,
                &["check", "--message-format=short"],
                &cwd,
                timeout,
            )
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
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).current_dir(cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn {}: {}", program, e))?;

    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(e)) => Err(format!("Failed to run {}: {}", program, e)),
        Err(_) => Err(format!(
            "{} timed out after {}s",
            program,
            timeout.as_secs_f64()
        )),
    }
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

/// Ensure agent_sessions, agent_messages, and projects tables exist
pub fn ensure_agent_tables(conn: &Connection) -> Result<(), String> {
    // Match migration 014: FK + role CHECK so the startup safety net never
    // diverges from the canonical plugin migration schema.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS agent_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            model_name TEXT NOT NULL,
            workspace_root TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        [],
    ).map_err(|e| format!("Create agent_sessions error: {}", e))?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS agent_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool')),
            content TEXT NOT NULL,
            tool_calls_json TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
        )",
        [],
    ).map_err(|e| format!("Create agent_messages error: {}", e))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_agent_messages_session_id ON agent_messages(session_id)",
        [],
    ).map_err(|e| format!("Create agent_messages index error: {}", e))?;
    // Attachments: add the column if it wasn't present (idempotent; safe if
    // the forward migration hasn't run yet on an existing DB).
    let _ = conn.execute(
        "ALTER TABLE agent_messages ADD COLUMN attachment_name TEXT",
        [],
    );
    conn.execute(
        "CREATE TABLE IF NOT EXISTS projects (
            workspace_root TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            last_opened_at TEXT NOT NULL
        )",
        [],
    ).map_err(|e| format!("Create projects error: {}", e))?;
    // One-time cleanup for rows written by older builds where the root was
    // only partially normalized (drive letter lowercased, but the rest of
    // the path kept its original casing). That produced duplicate-ish rows
    // and made `delete_project` match 0 rows. Collapse to a single
    // normalized key per project (keep the newest by last_opened_at) and
    // rewrite every remaining row to the fully-lowercased form.
    conn.execute(
        "DELETE FROM projects WHERE rowid NOT IN (
            SELECT MIN(rowid) FROM projects
            GROUP BY lower(replace(workspace_root, '\\', '/'))
        )",
        [],
    ).map_err(|e| format!("Dedupe projects error: {}", e))?;
    conn.execute(
        "UPDATE projects SET workspace_root = lower(replace(workspace_root, '\\', '/'))",
        [],
    ).map_err(|e| format!("Normalize projects error: {}", e))?;
    // Enforce FKs for this connection (SQLite defaults them off).
    let _ = conn.execute("PRAGMA foreign_keys = ON", []);
    Ok(())
}

/// Idempotent schema safety net. Called once at startup after the
/// tauri-plugin-sql forward migrations. All statements are CREATE TABLE IF
/// NOT EXISTS, so this is safe to run repeatedly and never diverges from the
/// canonical plugin migrations.
pub(crate) fn ensure_all_schema(conn: &Connection) -> Result<(), String> {
    // Chat (conversations/messages) first so Chat page never races agent-only bootstrap.
    crate::commands::ensure_chat_schema(conn)?;
    ensure_agent_tables(conn)?;
    crate::commands::ensure_optimization_settings_schema(conn)?;
    let _ = crate::license_manager::ensure_license_tables(conn);
    Ok(())
}

/// Convenience wrapper so non-command callers (e.g. verification harnesses)
/// can stand up the schema from a DB path without constructing a `Connection`.
pub fn ensure_schema_db(db_path: &std::path::Path) -> Result<(), String> {
    let conn = open_db_connection(db_path)?;
    ensure_agent_tables(&conn)
}

/// Open the SQLite database and set a busy timeout for concurrent access.
pub(crate) fn open_db_connection(db_path: &std::path::Path) -> Result<Connection, String> {
    let conn = Connection::open(db_path)
        .map_err(|e| format!("DB error: {}", e))?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))
        .map_err(|e| format!("DB busy_timeout error: {}", e))?;
    // F1: SQLite disables foreign keys per connection by default, which made
    // ON DELETE CASCADE on messages/agent_messages inert at runtime — deletes
    // left orphan rows. Enforce FKs on every opened connection.
    conn.execute("PRAGMA foreign_keys = ON", [])
        .map_err(|e| format!("DB foreign_keys error: {}", e))?;
    Ok(conn)
}

// ─── Project Persistence ───

pub fn list_projects_db(db_path: &std::path::Path) -> Result<Vec<Project>, String> {
    let conn = open_db_connection(db_path)?;
    let mut stmt = conn.prepare(
        "SELECT lower(replace(workspace_root, '\\', '/')), name, last_opened_at FROM projects ORDER BY last_opened_at DESC"
    ).map_err(|e| format!("Query error: {}", e))?;
    let rows = stmt.query_map([], |row| {
        Ok(Project {
            workspace_root: row.get(0)?,
            name: row.get(1)?,
            last_opened_at: row.get(2)?,
        })
    }).map_err(|e| format!("Query error: {}", e))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Row error: {}", e))
}

#[tauri::command]
pub async fn list_projects(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<Project>, String> {
    list_projects_db(db_path.as_path())
}

/// Normalize a workspace root for consistent storage and lookup.
/// Must match the frontend `normalizeRoot` in AgentTab.tsx:
/// - forward slashes
/// - trimmed trailing slashes
/// - entire path lowercased (Windows paths are case-insensitive; a
///   mismatch here previously let `delete_project` match 0 rows so a
///   "deleted" project silently survived and re-seeded on next launch)
pub fn normalize_workspace_root(root: &str) -> String {
    let mut normalized = root.replace('\\', "/");
    if normalized.len() >= 2 && normalized.as_bytes().get(1) == Some(&b':') {
        let drive = normalized[..1].to_lowercase();
        normalized.replace_range(..1, &drive);
    }
    normalized = normalized.to_lowercase();
    normalized.trim_end_matches('/').to_string()
}

pub fn upsert_project_db(
    db_path: &std::path::Path,
    workspace_root: String,
    name: String,
) -> Result<Project, String> {
    let conn = open_db_connection(db_path)?;
    let workspace_root = normalize_workspace_root(&workspace_root);
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(workspace_root) DO UPDATE SET name = excluded.name, last_opened_at = excluded.last_opened_at",
        rusqlite::params![&workspace_root, name, now],
    ).map_err(|e| format!("Upsert error: {}", e))?;
    Ok(Project { workspace_root, name, last_opened_at: now })
}

#[tauri::command]
pub async fn upsert_project(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
    name: String,
) -> Result<Project, String> {
    upsert_project_db(db_path.as_path(), workspace_root, name)
}

pub fn delete_project_db(
    db_path: &std::path::Path,
    workspace_root: String,
) -> Result<(), String> {
    let conn = open_db_connection(db_path)?;
    // Match case-insensitively: the frontend normalizes the whole path to
    // lowercase, but a project upserted before this fix may be stored with
    // mixed casing. A literal `=` match would hit 0 rows and the "deleted"
    // project would silently survive (and re-seed on next launch).
    // Cascade: explicitly delete agent_messages first. SQLite FK enforcement is
    // OFF by default at runtime, so ON DELETE CASCADE on agent_sessions is inert
    // unless PRAGMA foreign_keys=ON — orphaned messages would accumulate forever.
    conn.execute(
        "DELETE FROM agent_messages WHERE session_id IN (
            SELECT id FROM agent_sessions
            WHERE lower(replace(workspace_root, '\\', '/')) = lower(replace(?1, '\\', '/'))
        )",
        rusqlite::params![workspace_root],
    ).map_err(|e| format!("Delete messages error: {}", e))?;
    conn.execute(
        "DELETE FROM agent_sessions WHERE lower(replace(workspace_root, '\\', '/')) = lower(replace(?1, '\\', '/'))",
        rusqlite::params![workspace_root],
    ).map_err(|e| format!("Delete sessions error: {}", e))?;
    conn.execute(
        "DELETE FROM projects WHERE lower(replace(workspace_root, '\\', '/')) = lower(replace(?1, '\\', '/'))",
        rusqlite::params![workspace_root],
    ).map_err(|e| format!("Delete error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_project(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
) -> Result<(), String> {
    delete_project_db(db_path.as_path(), workspace_root)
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

pub fn create_agent_session_db(
    db_path: &std::path::Path,
    title: String,
    model_name: String,
    workspace_root: String,
) -> Result<AgentSession, String> {
    let conn = open_db_connection(db_path)?;
    let workspace_root = normalize_workspace_root(&workspace_root);
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![id, title, model_name, workspace_root, now, now],
    ).map_err(|e| format!("Insert error: {}", e))?;
    Ok(AgentSession { id, title, model_name, workspace_root, created_at: now.clone(), updated_at: now })
}

#[tauri::command]
pub async fn create_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    title: String,
    model_name: String,
    workspace_root: String,
) -> Result<AgentSession, String> {
    // Subscription gating: enforced in Rust only when gating_enabled() is on.
    license_manager.require_feature(crate::license_manager::Feature::AgentSessions)?;
    license_manager.check_usage(crate::license_manager::Feature::AgentSessions)?;
    create_agent_session_db(db_path.as_path(), title, model_name, workspace_root)
}

pub fn list_agent_sessions_db(
    db_path: &std::path::Path,
    workspace_root: String,
) -> Result<Vec<AgentSession>, String> {
    let conn = open_db_connection(db_path)?;
    let mut stmt = conn.prepare(
        "SELECT id, title, model_name, workspace_root, created_at, updated_at FROM agent_sessions WHERE lower(replace(workspace_root, '\\', '/')) = lower(replace(?1, '\\', '/')) ORDER BY updated_at DESC"
    ).map_err(|e| format!("Query error: {}", e))?;
    let rows = stmt.query_map(rusqlite::params![workspace_root], |row| {
        Ok(AgentSession {
            id: row.get(0)?,
            title: row.get(1)?,
            model_name: row.get(2)?,
            workspace_root: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
        })
    }).map_err(|e| format!("Query error: {}", e))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Row error: {}", e))
}

#[tauri::command]
pub async fn list_agent_sessions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
) -> Result<Vec<AgentSession>, String> {
    list_agent_sessions_db(db_path.as_path(), workspace_root)
}

#[tauri::command]
pub async fn get_agent_messages(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    limit: Option<i64>,
    before_id: Option<String>,
) -> Result<Vec<AgentMessageRow>, String> {
    let conn = open_db_connection(db_path.as_path())?;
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
        let mut stmt = conn.prepare(sql).map_err(|e| format!("Query error: {}", e))?;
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
) -> Result<AgentMessageRow, String> {
    let conn = open_db_connection(db_path.as_path())?;
    let id = id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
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
    ).map_err(|e| format!("Update error: {}", e))?;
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
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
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
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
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
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE agent_sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
        rusqlite::params![title, now, session_id],
    ).map_err(|e| format!("Update title error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
) -> Result<(), String> {
    let conn = open_db_connection(db_path.as_path())?;
    conn.execute("DELETE FROM agent_messages WHERE session_id = ?1", rusqlite::params![session_id])
        .map_err(|e| format!("Delete messages error: {}", e))?;
    conn.execute("DELETE FROM agent_sessions WHERE id = ?1", rusqlite::params![session_id])
        .map_err(|e| format!("Delete session error: {}", e))?;
    Ok(())
}

// ─── Git Checkpoints ───

#[tauri::command]
pub async fn git_checkpoint(
    workspace_root: String,
    message: String,
) -> Result<(), String> {
    reject_parent_dir_in_root(&workspace_root)?;
    let policy = Policy::new(&workspace_root)?;
    let cwd = policy.workspace_root().to_path_buf();
    if !cwd.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }

    let mut cmd = std::process::Command::new("git");
    cmd.args(["add", "-A"])
        .current_dir(&cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .map_err(|e| format!("Failed to run git add: {}", e))?;

    if !output.status.success() {
        return Err(format!("git add failed: {}", String::from_utf8_lossy(&output.stderr)));
    }

    let mut cmd = std::process::Command::new("git");
    cmd.args(["commit", "-m", &format!("checkpoint: {}", message), "--allow-empty"])
        .current_dir(&cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .map_err(|e| format!("Failed to run git commit: {}", e))?;

    if !output.status.success() {
        return Err(format!("git commit failed: {}", String::from_utf8_lossy(&output.stderr)));
    }

    Ok(())
}

#[tauri::command]
pub async fn git_undo_checkpoint(
    workspace_root: String,
) -> Result<(), String> {
    reject_parent_dir_in_root(&workspace_root)?;
    let policy = Policy::new(&workspace_root)?;
    let cwd = policy.workspace_root().to_path_buf();
    if !cwd.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }

    let mut cmd = std::process::Command::new("git");
    cmd.args(["reset", "--hard", "HEAD~1"])
        .current_dir(&cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .map_err(|e| format!("Failed to run git reset: {}", e))?;

    if !output.status.success() {
        return Err(format!("git reset failed: {}", String::from_utf8_lossy(&output.stderr)));
    }

    Ok(())
}

/// Validate git command arguments to prevent workspace escape.
///
/// Rejects flags that change git's working directory (-C, --work-tree,
/// --git-dir), parent-directory traversal (".."), and absolute paths that
/// resolve outside the canonical workspace root.
fn validate_git_args(args: &[String], workspace_root: &Path) -> Result<(), String> {
    for arg in args {
        // Reject explicit workspace-escape flags.
        if arg.starts_with("-C") || arg.starts_with("--work-tree") || arg.starts_with("--git-dir") {
            return Err("Git arguments may not change the working directory".to_string());
        }

        // Reject parent-directory traversal in any argument.
        if arg.contains("..") {
            return Err("Git argument contains parent-directory traversal".to_string());
        }

        // Reject absolute paths that resolve outside the workspace.
        let arg_path = Path::new(arg);
        if arg_path.is_absolute() {
            let resolved = arg_path
                .canonicalize()
                .unwrap_or_else(|_| arg_path.to_path_buf());
            let mut root_with_sep = workspace_root.to_path_buf();
            root_with_sep.push("");
            if resolved != *workspace_root && !resolved.starts_with(&root_with_sep) {
                return Err("Git argument contains absolute path outside workspace".to_string());
            }
        }
    }
    Ok(())
}

/// Run an arbitrary git command in the workspace and return its stdout.
/// The caller is responsible for ensuring the command is read-only or safe;
/// mutating commands should use dedicated commands like git_checkpoint.
#[tauri::command]
pub async fn run_git_command(
    workspace_root: String,
    args: Vec<String>,
) -> Result<String, String> {
    run_git_command_inner(&workspace_root, &args, Duration::from_secs(60), None).await
}

/// Inner git command runner with configurable timeout. Exposed for tests.
async fn run_git_command_inner(
    workspace_root: &str,
    args: &[String],
    timeout: Duration,
    override_git: Option<&str>,
) -> Result<String, String> {
    reject_parent_dir_in_root(workspace_root)?;
    let policy = Policy::new(workspace_root)?;
    let cwd = policy.workspace_root().to_path_buf();
    if !cwd.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }

    validate_git_args(args, &cwd)?;

    let program = override_git.unwrap_or("git");
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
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

    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("Failed to read directory: {}", e))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files
        if name.starts_with('.') {
            continue;
        }

        let path = entry.path();

        if path.is_dir() {
            // Skip common non-code directories
            if matches!(name.as_str(), "node_modules" | "target" | "dist" | "build" | ".git" | "__pycache__" | "venv" | ".venv") {
                continue;
            }
            results.extend(search_recursive(&path, query, file_pattern, root)?);
        } else if path.is_file() {
            // Filter by file pattern if provided
            if !file_pattern.is_empty() {
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("");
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
    results.sort_by(|a, b| {
        a.path.cmp(&b.path)
            .then(a.line_number.cmp(&b.line_number))
    });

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
    let normalized_original: String = original
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let normalized_search: String = search
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();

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
fn compute_char_ranges(original: &str, norm_start: usize, norm_len: usize) -> Option<(usize, usize)> {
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
        let search = "println ( \"hello\" )";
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
        nodes.sort_by(|a, b| {
            match (a.node_type.as_str(), b.node_type.as_str()) {
                ("directory", "file") => std::cmp::Ordering::Less,
                ("file", "directory") => std::cmp::Ordering::Greater,
                _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
            }
        });
        assert_eq!(nodes[0].node_type, "directory");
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
        let result = validate_path_for_write("src/main.rs", root.to_str().unwrap()).unwrap();
        assert_eq!(result, root.join("src").join("main.rs"));
    }

    #[test]
    fn validate_path_for_write_rejects_absolute_outside() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_path = outside.path().join("escape.txt");
        let result = validate_path_for_write(
            outside_path.to_str().unwrap(),
            root.to_str().unwrap(),
        );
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
        let result = validate_path_for_write(
            inside.to_str().unwrap(),
            root.to_str().unwrap(),
        )
        .unwrap();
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
        let result = validate_path_for_write(
            "escape_link/inside.txt",
            root.to_str().unwrap(),
        );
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

            let result = write_workspace_file(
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

            let result = delete_workspace_path(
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

            let result = rename_workspace_path(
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
            assert!(
                !dst.exists(),
                "destination file must not have been created"
            );
        }

        #[tokio::test]
        async fn run_git_command_outside_workspace_root_is_rejected() {
            let workspace = tempfile::tempdir().unwrap();
            let workspace_root = workspace.path().canonicalize().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let outside_dir = outside.path().canonicalize().unwrap();

            let result = run_git_command(
                workspace_root.to_str().unwrap().to_string(),
                vec![
                    "-C".to_string(),
                    outside_dir.to_str().unwrap().to_string(),
                    "status".to_string(),
                ],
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
                result.unwrap_err().to_lowercase().contains("working directory"),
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
                result.unwrap_err().to_lowercase().contains("working directory"),
                "expected working-directory error message"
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

            assert!(result.is_err(), "expected parent-dir traversal to be rejected");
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
                &["add".to_string(), outside_file.to_str().unwrap().to_string()],
                Duration::from_secs(1),
                None,
            )
            .await;

            assert!(result.is_err(), "expected absolute outside path to be rejected");
            assert!(
                result.unwrap_err().to_lowercase().contains("outside workspace"),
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

        assert!(
            result.is_err(),
            "expected outside path to be rejected"
        );
    }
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

        let results = search_code(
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

        let outside_matches = search_code(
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

        let visible = search_code(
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
) -> Result<std::collections::HashMap<String, String>, String> {
    crate::permissions::load_permissions(&workspace_root)
}

#[tauri::command]
pub async fn save_permission(
    workspace_root: String,
    tool_name: String,
    permission: String,
) -> Result<(), String> {
    crate::permissions::save_permission(&workspace_root, tool_name, permission)
}

/// Log a message from the frontend agent to the terminal (dev mode).
/// This bridges React console.log → Rust println so agent steps appear
/// in the `npm run tauri dev` terminal output.
#[tauri::command]
pub fn agent_log(message: String) {
    println!("[AGENT] {}", message);
}
