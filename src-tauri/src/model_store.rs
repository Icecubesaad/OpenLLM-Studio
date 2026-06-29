use crate::error::AppError;
use crate::models::Model;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

pub const MANIFEST_FILE: &str = "manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalModelManifest {
    pub name: String,
    pub file_name: String,
    pub file_path: String,
    pub size: i64,
    pub modified_at: String,
    pub source_repo: Option<String>,
    pub source_filename: Option<String>,
}

pub fn models_root_for_app(app_handle: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let default_root = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| AppError::RuntimeError(format!("Failed to resolve app data dir: {}", e)))?
        .join("models");

    // Check for custom download path in optimization settings
    if let Ok(app_data) = app_handle.path().app_data_dir() {
        let db_path = app_data.join("openllm_studio.db");
        if let Ok(conn) = rusqlite::Connection::open(&db_path) {
            // Ensure the column exists (mini migration for safety)
            let _ = conn.execute_batch(
                "ALTER TABLE optimization_settings ADD COLUMN model_download_path TEXT",
            );
            if let Ok(path) = conn.query_row(
                "SELECT model_download_path FROM optimization_settings WHERE id = 1",
                [],
                |row| row.get::<_, Option<String>>(0),
            ) {
                if let Some(ref p) = path {
                    let custom = Path::new(p);
                    if custom.is_dir() {
                        return Ok(custom.to_path_buf());
                    }
                }
            }
        }
    }

    std::fs::create_dir_all(&default_root)?;
    Ok(default_root)
}

pub fn ensure_model_dir(root: &Path, model_name: &str) -> Result<PathBuf, AppError> {
    std::fs::create_dir_all(root)?;
    let model_dir = root.join(sanitize_model_name(model_name));
    std::fs::create_dir_all(&model_dir)?;
    Ok(model_dir)
}

pub fn write_manifest(model_dir: &Path, manifest: &LocalModelManifest) -> Result<(), AppError> {
    let manifest_path = model_dir.join(MANIFEST_FILE);
    let manifest_json = serde_json::to_vec_pretty(manifest)?;
    std::fs::write(manifest_path, manifest_json)?;
    Ok(())
}

pub fn list_installed_models(root: &Path) -> Result<Vec<Model>, AppError> {
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut models = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }

        let manifest_path = entry.path().join(MANIFEST_FILE);
        if !manifest_path.exists() {
            continue;
        }

        let manifest: LocalModelManifest = serde_json::from_slice(&std::fs::read(&manifest_path)?)?;
        models.push(Model {
            name: manifest.name,
            size: manifest.size,
            modified_at: manifest.modified_at,
            source: None,
        });
    }

    models.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok(models)
}

pub fn list_installed_models_from_roots(roots: &[&Path]) -> Result<Vec<Model>, AppError> {
    let mut seen = std::collections::HashSet::new();
    let mut models = Vec::new();
    for root in roots {
        for model in list_installed_models(root)? {
            if seen.insert(model.name.clone()) {
                models.push(model);
            }
        }
    }
    models.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok(models)
}

pub fn get_manifest(root: &Path, model_name: &str) -> Result<Option<LocalModelManifest>, AppError> {
    if !root.exists() {
        return Ok(None);
    }

    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }

        let manifest_path = entry.path().join(MANIFEST_FILE);
        if !manifest_path.exists() {
            continue;
        }

        let manifest: LocalModelManifest = serde_json::from_slice(&std::fs::read(&manifest_path)?)?;
        if manifest.name == model_name {
            return Ok(Some(manifest));
        }
    }

    Ok(None)
}

pub fn get_manifest_from_roots(roots: &[&Path], model_name: &str) -> Result<Option<LocalModelManifest>, AppError> {
    for root in roots {
        if let Some(manifest) = get_manifest(root, model_name)? {
            return Ok(Some(manifest));
        }
    }
    Ok(None)
}

pub fn delete_model(root: &Path, model_name: &str) -> Result<(), AppError> {
    if !root.exists() {
        return Ok(());
    }

    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }

        let manifest_path = entry.path().join(MANIFEST_FILE);
        if !manifest_path.exists() {
            continue;
        }

        let manifest: LocalModelManifest = serde_json::from_slice(&std::fs::read(&manifest_path)?)?;
        if manifest.name == model_name {
            std::fs::remove_dir_all(entry.path())?;
            return Ok(());
        }
    }

    Ok(())
}

pub fn sanitize_model_name(model_name: &str) -> String {
    model_name
        .chars()
        .map(|ch| match ch {
            'a'..='z' | 'A'..='Z' | '0'..='9' => ch,
            _ => '_',
        })
        .collect()
}

/// Derive a model name from a GGUF filename.
/// Strips `.gguf` extension, removes quantization suffixes (Q4_K_M, F16, etc.),
/// and cleans up separator characters.
pub fn model_name_from_gguf(filename: &str) -> String {
    let name = filename
        .strip_suffix(".gguf")
        .unwrap_or(filename);

    // Use huggingface's quantization parser to identify the quant suffix
    if let Some(quant) = crate::huggingface::HfClient::parse_quantization(name) {
        // Find the quant in the name and strip it plus any preceding separator
        if let Some(pos) = name.to_lowercase().rfind(&quant.to_lowercase()) {
            let before = &name[..pos];
            // Strip trailing separators
            let trimmed = before.trim_end_matches(&['.', '-', '_'][..]);
            if !trimmed.is_empty() {
                return clean_model_name(trimmed);
            }
        }
    }

    clean_model_name(name)
}

fn clean_model_name(name: &str) -> String {
    name.trim()
        .replace("__", "_")
        .replace("--", "-")
        .replace("..", ".")
        .trim_matches(&['.', '-', '_'][..])
        .to_string()
}

/// Check if a GGUF filename is a split/sharded file.
fn is_split_gguf_name(filename: &str) -> bool {
    let lower = filename.to_lowercase();
    lower.contains("part-")
        || lower.contains("-00001-of-")
        || lower.contains(".gguf.")
        || lower.contains("of-000")
}

/// Recursively scan a directory for GGUF files, returning Model entries.
/// Skips hidden dirs, symlinks, and subdirs that already contain manifest.json.
/// Validates GGUF magic bytes to avoid listing corrupted files.
/// Capped at 500 files and 3 levels deep.
pub fn scan_external_path_for_gguf(path: &Path) -> Result<Vec<Model>, AppError> {
    eprintln!("[scan_external] scanning: {}", path.display());
    if !path.exists() {
        eprintln!("[scan_external] path does not exist: {}", path.display());
        return Ok(Vec::new());
    }

    let mut models = Vec::new();
    let mut file_count = 0usize;
    scan_dir(path, 0, &mut models, &mut file_count);
    eprintln!("[scan_external] found {} models, scanned {} gguf files", models.len(), file_count);
    Ok(models)
}

fn scan_dir(dir: &Path, depth: usize, models: &mut Vec<Model>, file_count: &mut usize) {
    if depth > 3 || *file_count >= 500 {
        return;
    }

    let dir_name = dir.file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();

    // Skip hidden directories
    if dir_name.starts_with('.') {
        return;
    }

    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[scan_external] read_dir failed for {}: {}", dir.display(), e);
            return;
        }
    };

    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();

        // Skip symlinks — only when we're sure it IS one. Use the stdlib
        // method that doesn't panic on unavailable metadata (e.g. OneDrive).
        if path.is_symlink() {
            continue;
        }

        let file_name = path.file_name()
            .map(|n| n.to_string_lossy())
            .unwrap_or_default();

        if path.is_dir() {
            if file_name.starts_with('.') {
                continue;
            }
            // Check if this subdirectory has a manifest. If so, use the
            // manifest's name but resolve the GGUF path relative to the
            // manifest's directory (not the absolute path inside the manifest,
            // which may be stale after the user moved the directory).
            let manifest_path = path.join(MANIFEST_FILE);
            if manifest_path.exists() {
                if let Ok(manifest_data) = std::fs::read(&manifest_path) {
                    if let Ok(manifest) = serde_json::from_slice::<LocalModelManifest>(&manifest_data) {
                        // Resolve the GGUF file from the same directory as the manifest
                        let actual_gguf = path.join(&manifest.file_name);
                        if actual_gguf.exists() {
                            eprintln!("[scan_external] using manifest for '{}' ({})", manifest.name, actual_gguf.display());
                            models.push(Model {
                                name: manifest.name,
                                size: manifest.size,
                                modified_at: manifest.modified_at,
                                source: Some("external".to_string()),
                            });
                            *file_count += 1;
                            continue;
                        } else {
                            eprintln!("[scan_external] manifest file_path stale, GGUF not at {} or {}",
                                manifest.file_path, actual_gguf.display());
                        }
                    }
                }
            }
            scan_dir(&path, depth + 1, models, file_count);
        } else if path.is_file() {
            let lower = file_name.to_lowercase();
            if lower.ends_with(".gguf") {
                *file_count += 1;
                if *file_count > 500 {
                    return;
                }

                // Skip split/sharded files
                if is_split_gguf_name(&file_name) {
                    eprintln!("[scan_external] skipped split file: {}", file_name);
                    continue;
                }

                // Validate GGUF magic bytes
                if !is_valid_gguf_file(&path) {
                    eprintln!("[scan_external] invalid GGUF (magic bytes): {}", path.display());
                    continue;
                }

                // Get file metadata
                let metadata = match std::fs::metadata(&path) {
                    Ok(m) => m,
                    Err(e) => {
                        eprintln!("[scan_external] metadata failed for {}: {}", path.display(), e);
                        continue;
                    }
                };

                let size = metadata.len() as i64;
                let modified_at = metadata.modified()
                    .ok()
                    .and_then(|t| {
                        let dt = t.duration_since(std::time::UNIX_EPOCH).ok()?;
                        // Format as ISO 8601
                        let secs = dt.as_secs();
                        let naive = chrono::DateTime::from_timestamp(secs as i64, 0)?;
                        Some(naive.format("%Y-%m-%dT%H:%M:%SZ").to_string())
                    })
                    .unwrap_or_else(|| String::new());

                let model_name = model_name_from_gguf(&file_name);

                eprintln!("[scan_external] found model '{}' from file '{}'", model_name, file_name);

                models.push(Model {
                    name: model_name,
                    size,
                    modified_at,
                    source: Some("external".to_string()),
                });
            }
        }
    }
}

/// Quick GGUF validation: check first 4 bytes are "GGUF".
fn is_valid_gguf_file(path: &Path) -> bool {
    if let Ok(mut f) = std::fs::File::open(path) {
        let mut buf = [0u8; 4];
        use std::io::Read;
        if f.read_exact(&mut buf).is_ok() {
            return &buf == b"GGUF";
        }
    }
    false
}

/// Find the absolute path of an external GGUF file matching the given model name.
pub fn find_external_gguf_path(
    db_path: &Path,
    model_name: &str,
) -> Result<Option<PathBuf>, AppError> {
    eprintln!("[find_external_gguf] searching for model '{}' in external paths", model_name);
    if !db_path.exists() {
        eprintln!("[find_external_gguf] db_path does not exist: {}", db_path.display());
        return Ok(None);
    }

    let conn = rusqlite::Connection::open(db_path)
        .map_err(|e| AppError::RuntimeError(format!("Failed to open DB for external GGUF search: {}", e)))?;

    let _ = conn.execute_batch(include_str!("../migrations/012_external_model_paths.sql"));

    let mut stmt = conn.prepare("SELECT path FROM external_model_paths ORDER BY created_at DESC")
        .map_err(|e| AppError::RuntimeError(format!("Failed to query external_model_paths: {}", e)))?;

    let paths: Vec<String> = stmt.query_map([], |row| row.get(0))
        .map_err(|e| AppError::RuntimeError(format!("Failed to read external paths: {}", e)))?
        .filter_map(|r| r.ok())
        .collect();

    eprintln!("[find_external_gguf] checking {} external paths", paths.len());

    for ext_path_str in &paths {
        let ext_path = Path::new(ext_path_str);
        eprintln!("[find_external_gguf] searching in: {}", ext_path_str);
        match find_gguf_in_dir(ext_path, model_name, 0) {
            Ok(Some(found)) => {
                eprintln!("[find_external_gguf] found at: {}", found.display());
                return Ok(Some(found));
            }
            Ok(None) => {
                eprintln!("[find_external_gguf] not found in: {}", ext_path_str);
                continue;
            }
            Err(e) => {
                eprintln!("[find_external_gguf] error in {}: {}", ext_path_str, e);
                continue;
            }
        }
    }

    eprintln!("[find_external_gguf] model '{}' not found in any external path", model_name);
    Ok(None)
}

fn find_gguf_in_dir(dir: &Path, model_name: &str, depth: usize) -> Result<Option<PathBuf>, AppError> {
    if depth > 3 {
        return Ok(None);
    }

    let dir_name = dir.file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();

    if dir_name.starts_with('.') {
        return Ok(None);
    }

    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(None),
    };

    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();
        if path.is_symlink() {
            continue;
        }

        let file_name = path.file_name()
            .map(|n| n.to_string_lossy())
            .unwrap_or_default();

        if path.is_dir() {
            if file_name.starts_with('.') {
                continue;
            }
            // Check if this subdirectory has a manifest.json matching the model name
            let manifest_path = path.join(MANIFEST_FILE);
            if manifest_path.exists() {
                if let Ok(manifest_data) = std::fs::read(&manifest_path) {
                    if let Ok(manifest) = serde_json::from_slice::<LocalModelManifest>(&manifest_data) {
                        if manifest.name == model_name {
                            let actual_gguf = path.join(&manifest.file_name);
                            if actual_gguf.exists() {
                                return Ok(Some(actual_gguf));
                            }
                        }
                    }
                }
            }
            if let Some(found) = find_gguf_in_dir(&path, model_name, depth + 1)? {
                return Ok(Some(found));
            }
        } else if path.is_file() {
            let lower = file_name.to_lowercase();
            if lower.ends_with(".gguf") {
                if is_split_gguf_name(&file_name) {
                    continue;
                }
                let derived = model_name_from_gguf(&file_name);
                if derived == model_name && is_valid_gguf_file(&path) {
                    return Ok(Some(path));
                }
            }
        }
    }

    Ok(None)
}
