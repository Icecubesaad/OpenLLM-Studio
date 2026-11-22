use crate::db::open_native_connection;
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
    /// SHA-256 of the model file recorded by the supply-chain notary.
    /// `default` keeps manifests written before Notary existed readable.
    #[serde(default)]
    pub sha256: Option<String>,
    /// Whether a notary signature was verified for this artifact.
    #[serde(default)]
    pub notary_verified: bool,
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
        if let Ok(conn) = open_native_connection(&db_path) {
            // Startup owns the full migration, but this path is also used by
            // recovery tools before the normal setup sequence.
            let _ = crate::commands::ensure_optimization_settings_schema(&conn);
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

        // Resilience: a single corrupt manifest.json must not wipe the whole
        // model list. Skip the bad dir, log it, keep serving every healthy
        // model. Previously `?` propagated the parse error and list_models()
        // returned Err for ALL models - the picker went silently empty.
        let manifest_bytes = match std::fs::read(&manifest_path) {
            Ok(bytes) => bytes,
            Err(e) => {
                eprintln!(
                    "[model_store] skipping '{}': cannot read manifest: {}",
                    entry.path().display(),
                    e
                );
                continue;
            }
        };
        let manifest: LocalModelManifest = match serde_json::from_slice(&manifest_bytes) {
            Ok(m) => m,
            Err(e) => {
                eprintln!(
                    "[model_store] skipping '{}': corrupt manifest: {}",
                    entry.path().display(),
                    e
                );
                continue;
            }
        };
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

pub fn get_manifest_from_roots(
    roots: &[&Path],
    model_name: &str,
) -> Result<Option<LocalModelManifest>, AppError> {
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
    let name = filename.strip_suffix(".gguf").unwrap_or(filename);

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
/// Matches the llama.cpp convention: `<base>-NNNNN-of-NNNNN.gguf`
fn is_split_gguf_name(filename: &str) -> bool {
    let lower = filename.to_lowercase();
    lower.contains("part-")
        || lower.contains("-00001-of-")
        || lower.contains(".gguf.")
        || lower.contains("of-000")
}

/// Extract the base name from a split GGUF filename.
/// `my-model-00001-of-00003.gguf` → `my-model`
/// Returns None if the filename is not a split file.
fn split_gguf_base_name(filename: &str) -> Option<String> {
    let name = filename.strip_suffix(".gguf").unwrap_or(filename);
    // Match the `-NNNNN-of-NNNNN` suffix pattern (llama.cpp convention)
    let re = regex::Regex::new(r"(.*)-\d{5}-of-\d{5}$").ok()?;
    re.captures(name)
        .and_then(|c| c.get(1))
        .map(|m| clean_model_name(m.as_str()))
        .or_else(|| {
            // Also handle "part-" style: `model.part-1.gguf` → `model`
            if name.contains("part-") {
                let base = name.split("part-").next().unwrap_or(name);
                let trimmed = base.trim_end_matches(&['.', '-', '_'][..]);
                if !trimmed.is_empty() {
                    return Some(clean_model_name(trimmed));
                }
            }
            None
        })
}

/// Given a split GGUF filename, construct the expected first-shard filename.
/// `my-model-00002-of-00003.gguf` → `my-model-00001-of-00003.gguf`
fn split_gguf_first_shard_name(filename: &str) -> Option<String> {
    let name = filename.strip_suffix(".gguf").unwrap_or(filename);
    let re = regex::Regex::new(r"(.*)-\d{5}-of-(\d{5})$").ok()?;
    let caps = re.captures(name)?;
    let base = caps.get(1)?.as_str();
    let count = caps.get(2)?.as_str();
    Some(format!("{}-00001-of-{}.gguf", base, count))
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

    // If this is an Ollama models directory, parse its manifest+blob layout.
    if is_ollama_models_dir(path) {
        eprintln!(
            "[scan_external] detected Ollama models directory: {}",
            path.display()
        );
        scan_ollama_dir(path, &mut models, &mut file_count);
    } else {
        scan_dir(path, 0, &mut models, &mut file_count);
    }

    // A split/sharded GGUF contributes one file per shard, but the picker
    // needs one model entry. Deduplicate by derived model name: keep the
    // first occurrence and accumulate the total size across shards.
    let mut unique: std::collections::HashMap<String, Model> = std::collections::HashMap::new();
    for model in models {
        unique
            .entry(model.name.clone())
            .and_modify(|existing| existing.size += model.size)
            .or_insert(model);
    }
    let models: Vec<Model> = unique.into_values().collect();

    eprintln!(
        "[scan_external] found {} models, scanned {} gguf files",
        models.len(),
        file_count
    );
    Ok(models)
}

fn scan_dir(dir: &Path, depth: usize, models: &mut Vec<Model>, file_count: &mut usize) {
    if depth > 3 || *file_count >= 500 {
        return;
    }

    let dir_name = dir
        .file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();

    // An explicitly selected root may itself be hidden (e.g., tempfile roots
    // or hidden import folders); only skip hidden descendants while recursing.
    if depth > 0 && dir_name.starts_with('.') {
        return;
    }

    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            eprintln!(
                "[scan_external] read_dir failed for {}: {}",
                dir.display(),
                e
            );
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
            eprintln!("[scan_dir debug] skipping symlink: {}", path.display());
            continue;
        }

        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy())
            .unwrap_or_default();
        eprintln!("[scan_dir debug] entry: {} is_dir={} is_file={}", path.display(), path.is_dir(), path.is_file());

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
                    if let Ok(manifest) =
                        serde_json::from_slice::<LocalModelManifest>(&manifest_data)
                    {
                        // Resolve the GGUF file from the same directory as the manifest
                        let actual_gguf = path.join(&manifest.file_name);
                        if actual_gguf.exists() {
                            eprintln!(
                                "[scan_external] using manifest for '{}' ({})",
                                manifest.name,
                                actual_gguf.display()
                            );
                            models.push(Model {
                                name: manifest.name,
                                size: manifest.size,
                                modified_at: manifest.modified_at,
                                source: Some("external".to_string()),
                            });
                            *file_count += 1;
                            continue;
                        } else {
                            eprintln!(
                                "[scan_external] manifest file_path stale, GGUF not at {} or {}",
                                manifest.file_path,
                                actual_gguf.display()
                            );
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

                // Validate GGUF magic bytes
                if !is_valid_gguf_file(&path) {
                    eprintln!(
                        "[scan_external] invalid GGUF (magic bytes): {}",
                        path.display()
                    );
                    continue;
                }

                // Get file metadata
                let metadata = match std::fs::metadata(&path) {
                    Ok(m) => m,
                    Err(e) => {
                        eprintln!(
                            "[scan_external] metadata failed for {}: {}",
                            path.display(),
                            e
                        );
                        continue;
                    }
                };

                let size = metadata.len() as i64;
                let modified_at = metadata
                    .modified()
                    .ok()
                    .and_then(|t| {
                        let dt = t.duration_since(std::time::UNIX_EPOCH).ok()?;
                        // Format as ISO 8601
                        let secs = dt.as_secs();
                        let naive = chrono::DateTime::from_timestamp(secs as i64, 0)?;
                        Some(naive.format("%Y-%m-%dT%H:%M:%SZ").to_string())
                    })
                    .unwrap_or_else(|| String::new());

                // Split/sharded GGUFs: derive name from the base (strip -NNNNN-of-NNNNN).
                // llama-server loads remaining shards automatically when given the first shard.
                let model_name = if is_split_gguf_name(&file_name) {
                    match split_gguf_base_name(&file_name) {
                        Some(base) => {
                            eprintln!(
                                "[scan_external] split shard grouped as '{}': {}",
                                base, file_name
                            );
                            base
                        }
                        None => {
                            eprintln!(
                                "[scan_external] could not parse split name, skipping: {}",
                                file_name
                            );
                            continue;
                        }
                    }
                } else {
                    model_name_from_gguf(&file_name)
                };

                eprintln!(
                    "[scan_external] found model '{}' from file '{}'",
                    model_name, file_name
                );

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
    eprintln!(
        "[find_external_gguf] searching for model '{}' in external paths",
        model_name
    );
    if !db_path.exists() {
        eprintln!(
            "[find_external_gguf] db_path does not exist: {}",
            db_path.display()
        );
        return Ok(None);
    }

    let conn = open_native_connection(db_path).map_err(|e| {
        AppError::RuntimeError(format!("Failed to open DB for external GGUF search: {}", e))
    })?;

    let _ = conn.execute_batch(include_str!("../migrations/012_external_model_paths.sql"));

    let mut stmt = conn
        .prepare("SELECT path FROM external_model_paths ORDER BY created_at DESC")
        .map_err(|e| {
            AppError::RuntimeError(format!("Failed to query external_model_paths: {}", e))
        })?;

    let paths: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| AppError::RuntimeError(format!("Failed to read external paths: {}", e)))?
        .filter_map(|r| r.ok())
        .collect();

    eprintln!(
        "[find_external_gguf] checking {} external paths",
        paths.len()
    );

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

    eprintln!(
        "[find_external_gguf] model '{}' not found in any external path",
        model_name
    );
    Ok(None)
}

fn find_gguf_in_dir(
    dir: &Path,
    model_name: &str,
    depth: usize,
) -> Result<Option<PathBuf>, AppError> {
    if depth > 3 {
        return Ok(None);
    }

    let dir_name = dir
        .file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();

    // An explicitly selected root may itself be hidden (often a hidden
    // tempdir or dot-folder import); only skip hidden descendants while
    // walking it.
    if depth > 0 && dir_name.starts_with('.') {
        return Ok(None);
    }

    // If this is an Ollama models directory, resolve via manifest+blob lookup.
    if depth == 0 && is_ollama_models_dir(dir) {
        eprintln!("[find_external_gguf] detected Ollama dir, using manifest resolver");
        if let Some(blob) = find_ollama_blob(dir, model_name) {
            return Ok(Some(blob));
        }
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

        let file_name = path
            .file_name()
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
                    if let Ok(manifest) =
                        serde_json::from_slice::<LocalModelManifest>(&manifest_data)
                    {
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
                // For split/sharded GGUFs, match by base name and resolve to the
                // first shard (llama-server loads the rest automatically).
                if is_split_gguf_name(&file_name) {
                    if let Some(base) = split_gguf_base_name(&file_name) {
                        if base == model_name {
                            // Try to find the -00001 shard in the same directory.
                            if let Some(first_shard) = split_gguf_first_shard_name(&file_name) {
                                let first_path = dir.join(&first_shard);
                                if first_path.exists() && is_valid_gguf_file(&first_path) {
                                    return Ok(Some(first_path));
                                }
                            }
                            // Fallback: if we can't find the -00001 shard,
                            // use this file if it happens to be the first shard.
                            if file_name.contains("-00001-of-") && is_valid_gguf_file(&path) {
                                return Ok(Some(path));
                            }
                        }
                    }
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

// ----------------------------------------------------------------------------
// Ollama support
// ----------------------------------------------------------------------------

/// Check if a directory looks like an Ollama models directory.
/// Ollama stores models under `<root>/manifests/` and `<root>/blobs/`.
fn is_ollama_models_dir(path: &Path) -> bool {
    path.join("manifests").is_dir() && path.join("blobs").is_dir()
}

/// Minimal Ollama manifest layer.
#[derive(Debug, serde::Deserialize)]
struct OllamaManifestLayer {
    #[serde(rename = "mediaType")]
    media_type: String,
    digest: String,
    size: i64,
}

/// Minimal Ollama manifest.
#[derive(Debug, serde::Deserialize)]
struct OllamaManifest {
    #[serde(default)]
    layers: Vec<OllamaManifestLayer>,
}

/// Scan an Ollama models directory (containing manifests/ + blobs/).
/// Walks manifests/ recursively, parses each JSON manifest, resolves the
/// model-weight layer's blob to `blobs/sha256-<digest>`, and validates GGUF magic.
fn scan_ollama_dir(root: &Path, models: &mut Vec<Model>, file_count: &mut usize) {
    let manifests_dir = root.join("manifests");
    let blobs_dir = root.join("blobs");
    eprintln!("[scan_ollama] scanning ollama dir: {}", root.display());
    scan_ollama_manifests(&manifests_dir, &manifests_dir, &blobs_dir, models, file_count);
}

fn scan_ollama_manifests(
    manifests_root: &Path,
    dir: &Path,
    blobs_dir: &Path,
    models: &mut Vec<Model>,
    file_count: &mut usize,
) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[scan_ollama] read_dir failed for {}: {}", dir.display(), e);
            return;
        }
    };

    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();

        if path.is_dir() {
            scan_ollama_manifests(manifests_root, &path, blobs_dir, models, file_count);
        } else if path.is_file() {
            *file_count += 1;
            if *file_count > 500 {
                return;
            }

            // The manifest file's path encodes the model name:
            // manifests/<registry>/<namespace>/<model>/<tag>
            // e.g. manifests/registry.ollama.ai/library/llama3/latest
            // The model name we expose is "<model>:<tag>" or just "<model>" if tag is "latest".
            let model_name = ollama_model_name_from_path(&path, manifests_root);
            if model_name.is_none() {
                continue;
            }
            let model_name = model_name.unwrap();

            // Parse the manifest JSON
            let manifest_data = match std::fs::read(&path) {
                Ok(d) => d,
                Err(e) => {
                    eprintln!(
                        "[scan_ollama] failed to read manifest {}: {}",
                        path.display(),
                        e
                    );
                    continue;
                }
            };
            let manifest: OllamaManifest = match serde_json::from_slice(&manifest_data) {
                Ok(m) => m,
                Err(e) => {
                    eprintln!(
                        "[scan_ollama] failed to parse manifest {}: {}",
                        path.display(),
                        e
                    );
                    continue;
                }
            };

            // Find the model-weight layer
            let model_layer = manifest
                .layers
                .iter()
                .find(|l| l.media_type == "application/vnd.ollama.image.model");
            let layer = match model_layer {
                Some(l) => l,
                None => {
                    eprintln!(
                        "[scan_ollama] no model layer in manifest {}",
                        path.display()
                    );
                    continue;
                }
            };

            // Resolve the blob path: blobs/sha256-<digest>
            // The digest is "sha256:<hex>" — the file is named "sha256-<hex>".
            let blob_name = layer.digest.replace(':', "-");
            let blob_path = blobs_dir.join(&blob_name);

            if !blob_path.exists() {
                eprintln!("[scan_ollama] blob not found: {}", blob_path.display());
                continue;
            }

            // Validate GGUF magic bytes (Ollama blobs are valid GGUF files)
            if !is_valid_gguf_file(&blob_path) {
                eprintln!(
                    "[scan_ollama] blob is not a valid GGUF: {}",
                    blob_path.display()
                );
                continue;
            }

            eprintln!(
                "[scan_ollama] found model '{}' → {}",
                model_name,
                blob_path.display()
            );

            models.push(Model {
                name: model_name,
                size: layer.size,
                modified_at: String::new(),
                source: Some("external".to_string()),
            });
        }
    }
}

/// Derive a model name from an Ollama manifest file path.
/// The manifests root is <root>/manifests, so relative path is:
/// <registry>/<namespace>/<model>/<tag>
/// We expose "<model>" (dropping registry/namespace) or "<model>:<tag>".
fn ollama_model_name_from_path(manifest_path: &Path, manifests_root: &Path) -> Option<String> {
    let rel = manifest_path.strip_prefix(manifests_root).ok()?;
    let components: Vec<String> = rel
        .components()
        .filter_map(|c| c.as_os_str().to_str().map(|s| s.to_string()))
        .collect();
    // Need at least <model>/<tag> (2 components after registry/namespace)
    if components.len() < 2 {
        return None;
    }
    let model = &components[components.len() - 2];
    let tag = &components[components.len() - 1];
    if tag == "latest" {
        Some(model.clone())
    } else {
        Some(format!("{}:{}", model, tag))
    }
}

/// Resolve a model name to an Ollama blob path within an Ollama models dir.
/// Returns the path to the GGUF blob if found.
fn find_ollama_blob(root: &Path, model_name: &str) -> Option<PathBuf> {
    let manifests_dir = root.join("manifests");
    let blobs_dir = root.join("blobs");
    if !manifests_dir.is_dir() || !blobs_dir.is_dir() {
        return None;
    }
    find_ollama_blob_in_manifests(&manifests_dir, &blobs_dir, model_name)
}

fn find_ollama_blob_in_manifests(
    dir: &Path,
    blobs_dir: &Path,
    model_name: &str,
) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries {
        let entry = entry.ok()?;
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_ollama_blob_in_manifests(&path, blobs_dir, model_name) {
                return Some(found);
            }
        } else if path.is_file() {
            let manifest_model_name = ollama_model_name_from_path(&path, dir.parent()?)?;
            if manifest_model_name != model_name {
                continue;
            }
            let manifest_data = std::fs::read(&path).ok()?;
            let manifest: OllamaManifest = serde_json::from_slice(&manifest_data).ok()?;
            let layer = manifest
                .layers
                .iter()
                .find(|l| l.media_type == "application/vnd.ollama.image.model")?;
            let blob_name = layer.digest.replace(':', "-");
            let blob_path = blobs_dir.join(&blob_name);
            if blob_path.exists() && is_valid_gguf_file(&blob_path) {
                return Some(blob_path);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Create a minimal valid GGUF file (just the magic bytes).
    fn make_fake_gguf(path: &Path) {
        let mut f = std::fs::File::create(path).unwrap();
        f.write_all(b"GGUF").unwrap();
        f.write_all(&[0u8; 64]).unwrap(); // some padding
    }

    // ---- split GGUF grouping ----

    #[test]
    fn test_is_split_gguf_name() {
        assert!(is_split_gguf_name("model-00001-of-00003.gguf"));
        assert!(is_split_gguf_name("model-00002-of-00003.gguf"));
        assert!(!is_split_gguf_name("model.gguf"));
        assert!(!is_split_gguf_name("Qwen3-8B.gguf"));
    }

    #[test]
    fn test_split_gguf_base_name() {
        assert_eq!(
            split_gguf_base_name("my-model-00001-of-00003.gguf"),
            Some("my-model".to_string())
        );
        assert_eq!(
            split_gguf_base_name("Qwen3-235B-00002-of-00005.gguf"),
            Some("Qwen3-235B".to_string())
        );
        assert_eq!(split_gguf_base_name("regular-model.gguf"), None);
    }

    #[test]
    fn test_split_gguf_first_shard_name() {
        assert_eq!(
            split_gguf_first_shard_name("my-model-00002-of-00003.gguf"),
            Some("my-model-00001-of-00003.gguf".to_string())
        );
        assert_eq!(
            split_gguf_first_shard_name("Qwen3-235B-00005-of-00005.gguf"),
            Some("Qwen3-235B-00001-of-00005.gguf".to_string())
        );
    }

    #[test]
    fn test_scan_split_gguf_yields_one_model_pointing_at_first_shard() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        // Create three split shards with valid GGUF magic
        for i in 1..=3 {
            let name = format!("big-model-0000{}-of-00003.gguf", i);
            make_fake_gguf(&dir.join(name));
        }
        // Also create a normal GGUF to ensure it's still found
        make_fake_gguf(&dir.join("small-model.gguf"));

        let models = scan_external_path_for_gguf(dir).unwrap();

        // Should find 2 models: big-model (grouped) + small-model
        assert_eq!(
            models.len(),
            2,
            "expected 2 models, got {}: {:?}",
            models.len(),
            models
        );

        let big = models.iter().find(|m| m.name == "big-model");
        assert!(big.is_some(), "big-model should be in results");

        let small = models.iter().find(|m| m.name == "small-model");
        assert!(small.is_some(), "small-model should be in results");
    }

    #[test]
    fn test_find_gguf_in_dir_resolves_split_shard_to_first() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        // Create shards — only the first needs valid GGUF magic for resolution
        make_fake_gguf(&dir.join("big-model-00001-of-00003.gguf"));
        make_fake_gguf(&dir.join("big-model-00002-of-00003.gguf"));
        make_fake_gguf(&dir.join("big-model-00003-of-00003.gguf"));

        let found = find_gguf_in_dir(dir, "big-model", 0).unwrap();
        assert!(found.is_some(), "should find the first shard");
        let found = found.unwrap();
        assert!(
            found.to_string_lossy().contains("-00001-of-00003"),
            "should resolve to the first shard, got: {}",
            found.display()
        );
    }

    // ---- Ollama support ----

    /// Create a fake Ollama models directory with one model.
    fn make_fake_ollama_dir(root: &Path, model: &str, tag: &str, digest: &str) {
        // blobs/sha256-<digest>
        let blobs_dir = root.join("blobs");
        std::fs::create_dir_all(&blobs_dir).unwrap();
        let blob_name = digest.replace(':', "-");
        make_fake_gguf(&blobs_dir.join(&blob_name));

        // manifests/registry.ollama.ai/library/<model>/<tag>
        let manifest_dir = root
            .join("manifests")
            .join("registry.ollama.ai")
            .join("library")
            .join(model);
        std::fs::create_dir_all(&manifest_dir).unwrap();

        let manifest_json = serde_json::json!({
            "schemaVersion": 2,
            "mediaType": "application/vnd.docker.distribution.manifest.v2+json",
            "config": {
                "mediaType": "application/vnd.docker.container.image.v1+json",
                "digest": "sha256:configplaceholder",
                "size": 485
            },
            "layers": [
                {
                    "mediaType": "application/vnd.ollama.image.model",
                    "digest": digest,
                    "size": 4661211424_i64
                },
                {
                    "mediaType": "application/vnd.ollama.image.license",
                    "digest": "sha256:licenseplaceholder",
                    "size": 12403
                }
            ]
        });
        std::fs::write(
            manifest_dir.join(tag),
            serde_json::to_vec_pretty(&manifest_json).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn test_is_ollama_models_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        assert!(!is_ollama_models_dir(root));

        std::fs::create_dir_all(root.join("manifests")).unwrap();
        std::fs::create_dir_all(root.join("blobs")).unwrap();

        assert!(is_ollama_models_dir(root));
    }

    #[test]
    fn test_scan_ollama_dir_finds_model() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        make_fake_ollama_dir(
            root,
            "llama3",
            "latest",
            "sha256:6a0746a1ec1aef3e7ec53868f220ff6e389f6f8ef87a01d77c96807de94ca2aa",
        );

        let models = scan_external_path_for_gguf(root).unwrap();
        assert_eq!(
            models.len(),
            1,
            "expected 1 model, got {}: {:?}",
            models.len(),
            models
        );
        assert_eq!(models[0].name, "llama3");
        assert_eq!(models[0].size, 4661211424);
    }

    #[test]
    fn test_scan_ollama_dir_finds_tagged_model() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        make_fake_ollama_dir(
            root,
            "qwen3",
            "8b",
            "sha256:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
        );

        let models = scan_external_path_for_gguf(root).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].name, "qwen3:8b");
    }

    #[test]
    fn test_find_ollama_blob_resolves_model() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let digest = "sha256:6a0746a1ec1aef3e7ec53868f220ff6e389f6f8ef87a01d77c96807de94ca2aa";

        make_fake_ollama_dir(root, "llama3", "latest", digest);

        let found = find_ollama_blob(root, "llama3");
        assert!(found.is_some(), "should find the blob for llama3");
        let found = found.unwrap();
        assert!(
            found.to_string_lossy().contains("sha256-6a0746a1"),
            "blob path should contain the digest, got: {}",
            found.display()
        );
    }

    #[test]
    fn test_find_gguf_in_dir_resolves_ollama_model() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let digest = "sha256:6a0746a1ec1aef3e7ec53868f220ff6e389f6f8ef87a01d77c96807de94ca2aa";

        make_fake_ollama_dir(root, "llama3", "latest", digest);

        let found = find_gguf_in_dir(root, "llama3", 0).unwrap();
        assert!(
            found.is_some(),
            "find_gguf_in_dir should resolve the Ollama model"
        );
        let found = found.unwrap();
        assert!(
            found.to_string_lossy().contains("sha256-6a0746a1"),
            "should resolve to the blob path, got: {}",
            found.display()
        );
    }

    #[test]
    fn test_scan_mixed_ollama_and_gguf_dir() {
        // A directory that is NOT an Ollama dir (no manifests/blobs) but
        // contains both regular and split GGUFs should still scan normally.
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        make_fake_gguf(&dir.join("normal.gguf"));
        make_fake_gguf(&dir.join("big-model-00001-of-00002.gguf"));
        make_fake_gguf(&dir.join("big-model-00002-of-00002.gguf"));

        let models = scan_external_path_for_gguf(dir).unwrap();
        assert_eq!(
            models.len(),
            2,
            "expected 2 models (normal + big-model), got {:?}",
            models
        );
        assert!(models.iter().any(|m| m.name == "normal"));
        assert!(models.iter().any(|m| m.name == "big-model"));
    }
}
