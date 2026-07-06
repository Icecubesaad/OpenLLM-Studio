use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use tauri::Emitter;
use rusqlite::Connection;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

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
fn validate_path(path: &str, workspace_root: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;

    // The `path` argument is workspace-relative (e.g. "src/index.ts").
    // We must join it with the workspace root before canonicalizing, otherwise
    // PathBuf::from(path).canonicalize() resolves relative to the Tauri
    // process's CWD (the install dir), not the user's project.
    let resolved = root.join(path);
    let canonical = resolved
        .canonicalize()
        .map_err(|e| format!("Invalid path: {}", e))?;

    if !canonical.starts_with(&root) {
        return Err("Path is outside workspace root".to_string());
    }

    Ok(canonical)
}

/// Validate a path for writing — the file does NOT need to exist yet.
/// We canonicalize the nearest existing ancestor directory and verify
/// the final resolved path stays inside the workspace root.
fn validate_path_for_write(path: &str, workspace_root: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;

    // The `path` argument is workspace-relative. Join it with the root so
    // downstream `.exists()` / `.canonicalize()` calls resolve against the
    // user's project, not the app's CWD.
    let resolved = root.join(path);

    // If the file already exists, canonicalize directly
    if resolved.exists() {
        let canonical = resolved
            .canonicalize()
            .map_err(|e| format!("Invalid path: {}", e))?;
        if !canonical.starts_with(&root) {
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

    // Re-append the trailing components (they don't exist yet but are safe)
    for component in trailing.into_iter().rev() {
        canonical.push(component);
    }

    if !canonical.starts_with(&root) {
        return Err("Path is outside workspace root".to_string());
    }

    Ok(canonical)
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

/// Read a file's contents as text
#[tauri::command]
pub async fn read_workspace_file(
    path: String,
    workspace_root: String,
) -> Result<String, String> {
    let validated = validate_path(&path, &workspace_root)?;

    if !validated.is_file() {
        return Err(format!("Path is not a file: {}", validated.display()));
    }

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
    let validated = validate_path_for_write(&path, &workspace_root)?;

    // Ensure parent directory exists
    if let Some(parent) = validated.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create directory: {}", e))?;
    }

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
    let validated = validate_path(&path, &workspace_root)?;

    if !validated.is_file() {
        return Err(format!("Path is not a file: {}", validated.display()));
    }

    let original = tokio::fs::read_to_string(&validated)
        .await
        .map_err(|e| format!("Failed to read file: {}", e))?;

    let new_content = apply_fuzzy_edit(&original, &search, &replace)?;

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
    let validated = validate_path_for_write(&path, &workspace_root)?;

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
    let validated = validate_path(&path, &workspace_root)?;

    // Safety: refuse to delete the workspace root itself
    let root = PathBuf::from(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;
    if validated == root {
        return Err("Cannot delete the workspace root directory".to_string());
    }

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
    let validated_old = validate_path(&old_path, &workspace_root)?;
    let validated_new = validate_path_for_write(&new_path, &workspace_root)?;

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
) -> Result<crate::models::ChatCompletionResult, String> {
    // Agent sessions gate: all coding agent usage requires Pro+
    license_manager.require_feature(crate::license_manager::Feature::AgentSessions)?;
    license_manager.check_usage(crate::license_manager::Feature::AgentSessions)?;

    let provider = provider.as_deref().unwrap_or("");
    let is_openrouter = provider == "openrouter" || (provider.is_empty() && model_name.contains('/'));
    let is_openai = provider == "openai";
    let is_claude = provider == "claude";

    let options = if is_openrouter || is_openai || is_claude {
        crate::models::ChatOptions {
            temperature: Some(0.1),
            num_ctx: Some(200000),
            num_predict: Some(16384),
            ..Default::default()
        }
    } else {
        // Spawn params (num_ctx, num_gpu, num_batch, num_thread, flash_attn, etc.)
        // are handled by RuntimeManager's cached spawn params from hardware detection.
        // Request-level params only: temperature and max output tokens.
        crate::models::ChatOptions {
            temperature: Some(0.1),
            num_predict: Some(16384),
            ..Default::default()
        }
    };

    // Gate cloud providers behind Pro tier
    if is_openrouter || is_openai || is_claude {
        license_manager.require_feature(crate::license_manager::Feature::CloudProviders)?;
    }

    let mut token_count = 0;
    let app_handle_tc = app_handle.clone();

    let result = if is_openrouter {
        let key = api_key.ok_or_else(|| "OpenRouter API key is required for cloud models. Set it in Settings > AI Providers.".to_string())?;
        runtime_manager
            .stream_openrouter_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                |token| {
                    token_count += 1;
                    let token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                |delta| {
                    app_handle_tc
                        .emit("chat-tool-delta", &delta)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_openai {
        let key = api_key.ok_or_else(|| "OpenAI API key is required. Set it in Settings > AI Providers.".to_string())?;
        runtime_manager
            .stream_openai_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                |token| {
                    token_count += 1;
                    let token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                |delta| {
                    app_handle_tc
                        .emit("chat-tool-delta", &delta)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else if is_claude {
        let key = api_key.ok_or_else(|| "Claude API key is required. Set it in Settings > AI Providers.".to_string())?;
        runtime_manager
            .stream_claude_chat_completion(
                &model_name,
                &key,
                &messages,
                Some(&options),
                tools.as_ref(),
                |token| {
                    token_count += 1;
                    let token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                |delta| {
                    app_handle_tc
                        .emit("chat-tool-delta", &delta)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    } else {
        runtime_manager
            .stream_chat_completion(
                &model_name,
                &messages,
                Some(&options),
                tools.as_ref(),
                false,
                |token| {
                    token_count += 1;
                    let token_event = serde_json::json!({
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("agent-token", &token_event)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit token: {}", e)))
                },
                |delta| {
                    app_handle_tc
                        .emit("chat-tool-delta", &delta)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit tool delta: {}", e)))
                },
            )
            .await
            .map_err(|e| format!("Chat failed: {}", e))?
    };

    // Record usage metrics for per-member tracking
    if let Some(metrics) = &result.metrics {
        let provider_str = if provider == "openrouter" || provider == "openai" || provider == "claude" { Some(provider.to_string()) } else { Some("local".to_string()) };
        let user_id = rusqlite::Connection::open(db_path.as_path()).ok()
            .and_then(|conn| conn.query_row("SELECT email FROM user_profile ORDER BY id DESC LIMIT 1", [], |row| row.get::<_, String>(0)).ok());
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
    let root = PathBuf::from(&workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;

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
    let abs_path = PathBuf::from(&workspace_root).join(&path);
    let ext = abs_path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let mut issues = Vec::new();

    match ext.as_str() {
        "ts" | "tsx" | "js" | "jsx" => {
            let mut cmd = std::process::Command::new("npx");
            cmd.args(["tsc", "--noEmit", "--pretty", "false"])
                .current_dir(&workspace_root);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let output = cmd.output()
                .map_err(|e| format!("Failed to run tsc: {}", e))?;

            let stderr = String::from_utf8_lossy(&output.stderr);
            for line in stderr.lines() {
                if let Some((file_info, msg)) = line.split_once(": error ") {
                    issues.push(LintIssue {
                        path: path.clone(),
                        line: extract_line_number(file_info),
                        message: msg.to_string(),
                        severity: "error".to_string(),
                    });
                } else if let Some((file_info, msg)) = line.split_once(": warning ") {
                    issues.push(LintIssue {
                        path: path.clone(),
                        line: extract_line_number(file_info),
                        message: msg.to_string(),
                        severity: "warning".to_string(),
                    });
                }
            }
        }
        "py" => {
            let mut cmd = std::process::Command::new("python");
            cmd.args(["-m", "py_compile", abs_path.to_str().unwrap_or("")])
                .current_dir(&workspace_root);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let output = cmd.output()
                .map_err(|e| format!("Failed to run py_compile: {}", e))?;

            let stderr = String::from_utf8_lossy(&output.stderr);
            for line in stderr.lines() {
                if !line.is_empty() {
                    issues.push(LintIssue {
                        path: path.clone(),
                        line: None,
                        message: line.to_string(),
                        severity: "error".to_string(),
                    });
                }
            }
        }
        "rs" => {
            let mut cmd = std::process::Command::new("cargo");
            cmd.args(["check", "--message-format=short"])
                .current_dir(&workspace_root);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let output = cmd.output()
                .map_err(|e| format!("Failed to run cargo check: {}", e))?;

            let stderr = String::from_utf8_lossy(&output.stderr);
            for line in stderr.lines() {
                if line.contains(": error[") || line.contains(": error: ") {
                    issues.push(LintIssue {
                        path: path.clone(),
                        line: extract_line_number(line),
                        message: line.split(':').last().unwrap_or(line).trim().to_string(),
                        severity: "error".to_string(),
                    });
                } else if line.contains(": warning[") || line.contains(": warning: ") {
                    issues.push(LintIssue {
                        path: path.clone(),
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
fn ensure_agent_tables(conn: &Connection) -> Result<(), String> {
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
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            tool_calls_json TEXT,
            created_at TEXT NOT NULL
        )",
        [],
    ).map_err(|e| format!("Create agent_messages error: {}", e))?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS projects (
            workspace_root TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            last_opened_at TEXT NOT NULL
        )",
        [],
    ).map_err(|e| format!("Create projects error: {}", e))?;
    Ok(())
}

// ─── Project Persistence ───

#[tauri::command]
pub async fn list_projects(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<Project>, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
    let mut stmt = conn.prepare(
        "SELECT workspace_root, name, last_opened_at FROM projects ORDER BY last_opened_at DESC"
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
pub async fn upsert_project(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
    name: String,
) -> Result<Project, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(workspace_root) DO UPDATE SET name = excluded.name, last_opened_at = excluded.last_opened_at",
        rusqlite::params![workspace_root, name, now],
    ).map_err(|e| format!("Upsert error: {}", e))?;
    Ok(Project { workspace_root, name, last_opened_at: now })
}

#[tauri::command]
pub async fn delete_project(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
) -> Result<(), String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
    conn.execute(
        "DELETE FROM projects WHERE workspace_root = ?1",
        rusqlite::params![workspace_root],
    ).map_err(|e| format!("Delete error: {}", e))?;
    Ok(())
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
}

#[tauri::command]
pub async fn create_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    title: String,
    model_name: String,
    workspace_root: String,
) -> Result<AgentSession, String> {
    license_manager.require_feature(crate::license_manager::Feature::AgentSessions)?;
    license_manager.check_usage(crate::license_manager::Feature::AgentSessions)?;
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![id, title, model_name, workspace_root, now, now],
    ).map_err(|e| format!("Insert error: {}", e))?;
    Ok(AgentSession { id, title, model_name, workspace_root, created_at: now.clone(), updated_at: now })
}

#[tauri::command]
pub async fn list_agent_sessions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: String,
) -> Result<Vec<AgentSession>, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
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
pub async fn get_agent_messages(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
) -> Result<Vec<AgentMessageRow>, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
    let mut stmt = conn.prepare(
        "SELECT id, session_id, role, content, tool_calls_json, created_at FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC"
    ).map_err(|e| format!("Query error: {}", e))?;
    let rows = stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(AgentMessageRow {
            id: row.get(0)?,
            session_id: row.get(1)?,
            role: row.get(2)?,
            content: row.get(3)?,
            tool_calls_json: row.get(4)?,
            created_at: row.get(5)?,
        })
    }).map_err(|e| format!("Query error: {}", e))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Row error: {}", e))
}

#[tauri::command]
pub async fn save_agent_message(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    role: String,
    content: String,
    tool_calls_json: Option<String>,
) -> Result<AgentMessageRow, String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO agent_messages (id, session_id, role, content, tool_calls_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![id, session_id, role, content, tool_calls_json, now],
    ).map_err(|e| format!("Insert error: {}", e))?;
    // Update session's updated_at
    conn.execute(
        "UPDATE agent_sessions SET updated_at = ?1 WHERE id = ?2",
        rusqlite::params![now, session_id],
    ).map_err(|e| format!("Update error: {}", e))?;
    Ok(AgentMessageRow { id, session_id, role, content, tool_calls_json, created_at: now })
}

#[tauri::command]
pub async fn rename_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
) -> Result<(), String> {
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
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
    let conn = Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {}", e))?;
    ensure_agent_tables(&conn)?;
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
    let mut cmd = std::process::Command::new("git");
    cmd.args(["add", "-A"])
        .current_dir(&workspace_root);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .map_err(|e| format!("Failed to run git add: {}", e))?;

    if !output.status.success() {
        return Err(format!("git add failed: {}", String::from_utf8_lossy(&output.stderr)));
    }

    let mut cmd = std::process::Command::new("git");
    cmd.args(["commit", "-m", &format!("checkpoint: {}", message), "--allow-empty"])
        .current_dir(&workspace_root);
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
    let mut cmd = std::process::Command::new("git");
    cmd.args(["reset", "--hard", "HEAD~1"])
        .current_dir(&workspace_root);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .map_err(|e| format!("Failed to run git reset: {}", e))?;

    if !output.status.success() {
        return Err(format!("git reset failed: {}", String::from_utf8_lossy(&output.stderr)));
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
    let mut cmd = std::process::Command::new("git");
    cmd.args(&args)
        .current_dir(&workspace_root)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .map_err(|e| format!("Failed to run git command: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("git {} failed: {}", args.join(" "), stderr));
    }

    Ok(stdout)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    pub path: String,
    pub line_number: usize,
    pub line_content: String,
    pub match_start: usize,
    pub match_end: usize,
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
                            path: path.to_string_lossy().to_string(),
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
