use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbeddingConfig {
    pub model_id: String,
    pub model_path: String,
    pub server_port: u16,
    pub context_size: usize,
}

impl Default for EmbeddingConfig {
    fn default() -> Self {
        Self {
            model_id: "nomic-embed-text-v1.5".to_string(),
            model_path: "".to_string(),
            server_port: 11435,
            context_size: 2048,
        }
    }
}

#[derive(Debug)]
pub struct EmbeddingModel {
    config: EmbeddingConfig,
    server_url: String,
    child: Option<Child>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbeddingRequest<'a> {
    pub content: &'a str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbeddingResponse {
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchEmbeddingRequest {
    pub contents: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchEmbeddingResponse {
    pub embeddings: Vec<Vec<f32>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CodeChunk {
    pub id: i64,
    pub file_path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub content: String,
    pub content_hash: String,
    pub embedding: Option<Vec<f32>>,
    pub score: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticSearchRequest {
    pub workspace_path: String,
    pub query: String,
    pub limit: usize,
    pub model_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticSearchResult {
    pub file_path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub content: String,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexingConfig {
    pub chunk_size: usize,
    pub chunk_overlap: usize,
    pub batch_size: usize,
}

impl Default for IndexingConfig {
    fn default() -> Self {
        Self {
            chunk_size: 512,
            chunk_overlap: 128,
            batch_size: 32,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexingStats {
    pub files_indexed: usize,
    pub chunks_indexed: usize,
    pub chunks_deleted: usize,
    pub errors: Vec<String>,
}

pub fn ensure_search_tables(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(include_str!("../migrations/018_semantic_search.sql"))
}

impl EmbeddingModel {
    pub fn spawn(config: EmbeddingConfig) -> Result<Self, String> {
        if !Path::new(&config.model_path).exists() {
            return Err(format!("Model path does not exist: {}", config.model_path));
        }
        let server_url = format!("http://127.0.0.1:{}", config.server_port);
        let mut child = Command::new("llama-server")
            .arg("--model")
            .arg(&config.model_path)
            .arg("--port")
            .arg(config.server_port.to_string())
            .arg("--ctx-size")
            .arg(config.context_size.to_string())
            .arg("--embedding")
            .arg("--no-web")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to spawn embedding server: {e}"))?;

        // Wait briefly for server to start
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(30) {
            if Self::health_check(&server_url).unwrap_or(false) {
                return Ok(Self {
                    config,
                    server_url,
                    child: Some(child),
                });
            }
            if let Some(ref mut s) = child.try_wait().ok().flatten() {
                return Err(format!("Embedding server exited early with status: {:?}", s));
            }
            thread::sleep(Duration::from_millis(200));
        }
        let _ = child.kill();
        Err("Embedding server failed to become ready within 30s".to_string())
    }

    fn health_check(url: &str) -> Result<bool, String> {
        // Even though this talks to the app-owned loopback embedding server,
        // re-gate redirects so a compromised local server cannot bounce the
        // request into a host denied by the egress policy.
        let client = reqwest::blocking::Client::builder()
            .redirect(crate::egress::egress_checked_redirect_policy())
            .build()
            .map_err(|e| e.to_string())?;
        let resp = client
            .get(format!("{}/health", url))
            .send()
            .map_err(|e| e.to_string())?;
        Ok(resp.status() == 200)
    }

    pub fn is_ready(&self) -> bool {
        Self::health_check(&self.server_url).unwrap_or(false)
    }

    pub fn embed(&self, text: &str) -> Result<Vec<f32>, String> {
        let client = reqwest::blocking::Client::builder()
            .redirect(crate::egress::egress_checked_redirect_policy())
            .build()
            .map_err(|e| format!("Failed to build embedding client: {e}"))?;
        let req = EmbeddingRequest { content: text };
        let resp: EmbeddingResponse = client
            .post(format!("{}/embedding", self.server_url))
            .json(&req)
            .send()
            .map_err(|e| format!("Embedding request failed: {e}"))?
            .json()
            .map_err(|e| format!("Failed to parse embedding response: {e}"))?;
        Ok(resp.embedding)
    }

    pub fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let mut embeddings = Vec::with_capacity(texts.len());
        for text in texts {
            embeddings.push(self.embed(text)?);
        }
        Ok(embeddings)
    }

    pub fn stop(mut self) -> Result<(), String> {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        Ok(())
    }
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || b.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for i in 0..a.len() {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    let denom = (na.sqrt() * nb.sqrt()).max(f32::EPSILON);
    (dot / denom).clamp(-1.0, 1.0)
}

pub fn normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > f32::EPSILON {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".next",
    "__pycache__",
    ".venv",
    "venv",
];

const SKIP_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "ico", "svg", "bmp", "tiff",
    "exe", "dll", "so", "dylib", "bin", "lock",
    "ttf", "woff", "woff2", "eot", "otf",
    "mp3", "mp4", "wav", "ogg", "webm", "mov", "avi",
    "zip", "tar", "gz", "bz2", "7z", "rar",
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
    "sqlite", "db", "db-journal", "wal",
];

pub fn is_binary_or_skip(path: &Path) -> bool {
    if let Some(file_name) = path.file_name().and_then(|n| n.to_str()) {
        if SKIP_DIRS.iter().any(|d| file_name == *d) {
            return true;
        }
    }

    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        let ext_lower = ext.to_lowercase();
        if SKIP_EXTENSIONS.iter().any(|e| *e == ext_lower) {
            return true;
        }
    }

    false
}

pub fn walk_workspace_files(workspace_path: &str) -> Vec<PathBuf> {
    let root = Path::new(workspace_path);
    if !root.is_dir() {
        return Vec::new();
    }

    let mut files = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !is_binary_or_skip(e.path()))
    {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let path = entry.path();
        if path.is_file() && !is_binary_or_skip(path) {
            files.push(path.to_path_buf());
        }
    }
    files
}

pub fn chunk_file_content(
    content: &str,
    chunk_size: usize,
    overlap: usize,
) -> Vec<(usize, usize, String)> {
    if chunk_size == 0 {
        return Vec::new();
    }

    let lines: Vec<&str> = content.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let mut chunks = Vec::new();
    let step = chunk_size.saturating_sub(overlap).max(1);
    let mut start = 0;

    while start < lines.len() {
        let end = (start + chunk_size).min(lines.len());
        let chunk_text = lines[start..end].join("\n");
        chunks.push((start + 1, end, chunk_text));
        if end == lines.len() {
            break;
        }
        start += step;
    }

    chunks
}

fn hash_content(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hex::encode(hasher.finalize())
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub fn embedding_to_blob(embedding: &[f32]) -> Vec<u8> {
    let mut blob = Vec::with_capacity(embedding.len() * 4);
    for v in embedding {
        blob.extend_from_slice(&v.to_le_bytes());
    }
    blob
}

pub fn blob_to_embedding(blob: &[u8]) -> Vec<f32> {
    if blob.len() % 4 != 0 {
        return Vec::new();
    }
    let mut embedding = Vec::with_capacity(blob.len() / 4);
    for chunk in blob.chunks_exact(4) {
        let bytes: [u8; 4] = match chunk.try_into() {
            Ok(b) => b,
            Err(_) => return Vec::new(),
        };
        embedding.push(f32::from_le_bytes(bytes));
    }
    embedding
}

pub fn index_workspace(
    db_path: &str,
    workspace_path: &str,
    model: &EmbeddingModel,
    config: &IndexingConfig,
) -> Result<IndexingStats, String> {
    let mut stats = IndexingStats {
        files_indexed: 0,
        chunks_indexed: 0,
        chunks_deleted: 0,
        errors: Vec::new(),
    };

    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_search_tables(&conn).map_err(|e| format!("Schema error: {e}"))?;

    let files = walk_workspace_files(workspace_path);
    let mut current_file_paths: HashSet<String> = HashSet::new();

    // Load existing chunks for this workspace.
    let mut existing_hashes: HashSet<(String, usize, String)> = HashSet::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT file_path, start_line, content_hash FROM code_chunks WHERE workspace_path = ?1",
            )
            .map_err(|e| format!("Prepare error: {e}"))?;
        let rows = stmt
            .query_map(params![workspace_path], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, usize>(1)?, row.get::<_, String>(2)?))
            })
            .map_err(|e| format!("Query error: {e}"))?;
        for row in rows {
            if let Ok((file_path, start_line, content_hash)) = row {
                existing_hashes.insert((file_path, start_line, content_hash));
            }
        }
    }

    let mut chunks_to_embed: Vec<(String, usize, usize, String, String)> = Vec::new();

    for file_path in &files {
        let relative_path = match file_path.strip_prefix(workspace_path) {
            Ok(p) => p.to_string_lossy().to_string(),
            Err(_) => file_path.to_string_lossy().to_string(),
        };

        let content = match fs::read_to_string(file_path) {
            Ok(c) => c,
            Err(e) => {
                stats.errors.push(format!("{}: {e}", file_path.display()));
                continue;
            }
        };

        current_file_paths.insert(relative_path.clone());
        let chunks = chunk_file_content(&content, config.chunk_size, config.chunk_overlap);

        for (start_line, end_line, chunk_text) in chunks {
            let content_hash = hash_content(&chunk_text);
            if existing_hashes.contains(&(relative_path.clone(), start_line, content_hash.clone())) {
                continue;
            }
            chunks_to_embed.push((
                relative_path.clone(),
                start_line,
                end_line,
                chunk_text,
                content_hash,
            ));
        }

        stats.files_indexed += 1;
    }

    // Compute embeddings in batches and insert/update rows.
    let mut batch: Vec<String> = Vec::with_capacity(config.batch_size);
    let mut batch_meta: Vec<(String, usize, usize, String)> = Vec::with_capacity(config.batch_size);

    for (relative_path, start_line, end_line, chunk_text, content_hash) in chunks_to_embed {
        batch.push(chunk_text);
        batch_meta.push((relative_path, start_line, end_line, content_hash));

        if batch.len() >= config.batch_size {
            process_embedding_batch(&conn, workspace_path, &mut batch, &mut batch_meta, &mut stats, model)?;
        }
    }

    if !batch.is_empty() {
        process_embedding_batch(&conn, workspace_path, &mut batch, &mut batch_meta, &mut stats, model)?;
    }

    // Delete stale chunks: files no longer present or chunks no longer valid.
    let mut deleted = 0;
    {
        let mut stmt = conn
            .prepare("DELETE FROM code_chunks WHERE workspace_path = ?1 AND file_path = ?2")
            .map_err(|e| format!("Prepare delete error: {e}"))?;
        for (file_path, _, _) in &existing_hashes {
            if !current_file_paths.contains(file_path) {
                let rows = stmt.execute(params![workspace_path, file_path])
                    .map_err(|e| format!("Delete error: {e}"))?;
                deleted += rows;
            }
        }
    }
    stats.chunks_deleted += deleted;

    let updated_at = now_secs();
    conn.execute(
        "INSERT INTO semantic_search_config (workspace_path, embedding_model_id, last_indexed_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(workspace_path) DO UPDATE SET
            embedding_model_id = excluded.embedding_model_id,
            last_indexed_at = excluded.last_indexed_at",
        params![workspace_path, model.config.model_id, updated_at],
    )
    .map_err(|e| format!("Config upsert error: {e}"))?;

    Ok(stats)
}

fn process_embedding_batch(
    conn: &Connection,
    workspace_path: &str,
    batch: &mut Vec<String>,
    batch_meta: &mut Vec<(String, usize, usize, String)>,
    stats: &mut IndexingStats,
    model: &EmbeddingModel,
) -> Result<(), String> {
    let embeddings = model.embed_batch(batch).map_err(|e| format!("Embedding error: {e}"))?;
    if embeddings.len() != batch_meta.len() {
        return Err("Embedding batch returned wrong number of embeddings".to_string());
    }

    let mut stmt = conn
        .prepare(
            "INSERT INTO code_chunks
             (workspace_path, file_path, start_line, end_line, content, content_hash, embedding, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(workspace_path, file_path, start_line) DO UPDATE SET
                end_line = excluded.end_line,
                content = excluded.content,
                content_hash = excluded.content_hash,
                embedding = excluded.embedding,
                updated_at = excluded.updated_at",
        )
        .map_err(|e| format!("Prepare insert error: {e}"))?;

    let updated_at = now_secs();
    for (i, (relative_path, start_line, end_line, content_hash)) in batch_meta.drain(..).enumerate() {
        let embedding = &embeddings[i];
        let blob = embedding_to_blob(embedding);
        stmt.execute(params![
            workspace_path,
            relative_path,
            start_line,
            end_line,
            &batch[i],
            content_hash,
            blob,
            updated_at,
        ])
        .map_err(|e| format!("Insert error: {e}"))?;
        stats.chunks_indexed += 1;
    }

    batch.clear();
    Ok(())
}

pub fn reindex_workspace(
    db_path: &str,
    workspace_path: &str,
    model: &EmbeddingModel,
    config: &IndexingConfig,
) -> Result<IndexingStats, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "DELETE FROM code_chunks WHERE workspace_path = ?1",
        params![workspace_path],
    )
    .map_err(|e| format!("Truncate error: {e}"))?;

    index_workspace(db_path, workspace_path, model, config)
}

fn semantic_search_with_embed_fn<E>(
    db_path: &str,
    workspace_path: &str,
    query: &str,
    embed_fn: E,
    limit: usize,
) -> Result<Vec<SemanticSearchResult>, String>
where
    E: Fn(&str) -> Result<Vec<f32>, String>,
{
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_search_tables(&conn).map_err(|e| format!("Schema error: {e}"))?;

    let mut query_vec = embed_fn(query).map_err(|e| format!("Embedding error: {e}"))?;
    normalize(&mut query_vec);

    let mut stmt = conn
        .prepare(
            "SELECT file_path, start_line, end_line, content, embedding
             FROM code_chunks
             WHERE workspace_path = ?1 AND embedding IS NOT NULL",
        )
        .map_err(|e| format!("Prepare error: {e}"))?;

    let rows = stmt
        .query_map(params![workspace_path], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, usize>(1)?,
                row.get::<_, usize>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Vec<u8>>(4)?,
            ))
        })
        .map_err(|e| format!("Query error: {e}"))?;

    let mut results = Vec::new();
    for row in rows {
        let (file_path, start_line, end_line, content, blob) =
            row.map_err(|e| format!("Row error: {e}"))?;
        let chunk_vec = blob_to_embedding(&blob);
        if chunk_vec.is_empty() || chunk_vec.len() != query_vec.len() {
            continue;
        }
        let score = cosine_similarity(&query_vec, &chunk_vec);
        results.push(SemanticSearchResult {
            file_path,
            start_line,
            end_line,
            content,
            score,
        });
    }

    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    results.truncate(limit);
    Ok(results)
}

pub fn semantic_search(
    db_path: &str,
    workspace_path: &str,
    query: &str,
    model: &EmbeddingModel,
    limit: usize,
) -> Result<Vec<SemanticSearchResult>, String> {
    semantic_search_with_embed_fn(db_path, workspace_path, query, |text| model.embed(text), limit)
}

#[tauri::command]
pub async fn semantic_search_command(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    db_path: String,
    workspace_path: String,
    query: String,
    limit: usize,
    model_path: String,
) -> Result<Vec<SemanticSearchResult>, String> {
    license_manager.require_feature(crate::license_manager::Feature::SemanticSearch)?;

    let config = EmbeddingConfig {
        model_id: "nomic-embed-text-v1.5".to_string(),
        model_path,
        server_port: 11435,
        context_size: 2048,
    };

    let model = EmbeddingModel::spawn(config)?;
    let result = semantic_search(&db_path, &workspace_path, &query, &model, limit);
    let _ = model.stop();
    result
}

#[tauri::command]
pub async fn index_workspace_command(
    _app_handle: tauri::AppHandle,
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    workspace_path: String,
    model_path: String,
) -> Result<IndexingStats, String> {
    license_manager.require_feature(crate::license_manager::Feature::SemanticSearch)?;

    let model_id = "nomic-embed-text-v1.5".to_string();
    let config = EmbeddingConfig {
        model_id: model_id.clone(),
        model_path: model_path.clone(),
        server_port: 11435,
        context_size: 2048,
    };

    let model = EmbeddingModel::spawn(config)?;
    let indexing_config = IndexingConfig::default();
    let result = index_workspace(db_path.as_path().to_str().unwrap_or(""), &workspace_path, &model, &indexing_config);
    let _ = model.stop();
    result
}

#[tauri::command]
pub fn get_embedding_models() -> Vec<String> {
    vec![
        "nomic-embed-text-v1.5".to_string(),
        "bge-small-en-v1.5".to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cosine_identical_is_one() {
        let v = vec![1.0f32, 2.0, 3.0];
        assert!((cosine_similarity(&v, &v) - 1.0).abs() < 1e-5);
    }

    #[test]
    fn cosine_orthogonal_is_zero() {
        let a = vec![1.0f32, 0.0, 0.0];
        let b = vec![0.0f32, 1.0, 0.0];
        assert!(cosine_similarity(&a, &b).abs() < 1e-5);
    }

    #[test]
    fn normalize_produces_unit_vector() {
        let mut v = vec![3.0f32, 4.0, 0.0];
        normalize(&mut v);
        let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-5);
    }

    #[test]
    fn chunk_file_content_respects_size_and_overlap() {
        let content = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10";
        let chunks = chunk_file_content(content, 4, 1);
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0], (1, 4, "1\n2\n3\n4".to_string()));
        assert_eq!(chunks[1], (4, 7, "4\n5\n6\n7".to_string()));
        assert_eq!(chunks[2], (7, 10, "7\n8\n9\n10".to_string()));
    }

    #[test]
    fn chunk_file_content_handles_empty_content() {
        let chunks = chunk_file_content("", 4, 1);
        assert!(chunks.is_empty());
    }

    #[test]
    fn chunk_file_content_single_chunk_when_short() {
        let content = "a\nb\nc";
        let chunks = chunk_file_content(content, 10, 1);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0], (1, 3, content.to_string()));
    }

    #[test]
    fn is_binary_or_skip_skips_common_binary_extensions() {
        assert!(is_binary_or_skip(Path::new("logo.png")));
        assert!(is_binary_or_skip(Path::new("app.exe")));
        assert!(is_binary_or_skip(Path::new("font.ttf")));
        assert!(is_binary_or_skip(Path::new("archive.zip")));
    }

    #[test]
    fn is_binary_or_skip_skips_skip_dirs() {
        assert!(is_binary_or_skip(Path::new("node_modules")));
        assert!(is_binary_or_skip(Path::new(".git")));
        assert!(is_binary_or_skip(Path::new("target")));
    }

    #[test]
    fn is_binary_or_skip_allows_text_files() {
        assert!(!is_binary_or_skip(Path::new("src/main.rs")));
        assert!(!is_binary_or_skip(Path::new("README.md")));
        assert!(!is_binary_or_skip(Path::new("package.json")));
    }

    #[test]
    fn embedding_blob_roundtrip() {
        let original = vec![1.0f32, 2.0, 3.0, -4.5];
        let blob = embedding_to_blob(&original);
        let decoded = blob_to_embedding(&blob);
        assert_eq!(original, decoded);
    }

    #[test]
    fn blob_to_embedding_returns_empty_for_malformed_input() {
        assert!(blob_to_embedding(&[0u8, 1, 2]).is_empty());
    }

    fn fake_embed(text: &str) -> Result<Vec<f32>, String> {
        const DIM: usize = 8;
        let mut vec = vec![0.0f32; DIM];
        let mut hash: u64 = 0;
        for b in text.bytes() {
            hash = hash.wrapping_mul(31).wrapping_add(b as u64);
        }
        vec[(hash as usize) % DIM] = 1.0;
        Ok(vec)
    }

    fn temp_db_path(prefix: &str) -> String {
        let mut path = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        path.push(format!("{}_{}.db", prefix, nanos));
        path.to_string_lossy().to_string()
    }

    #[test]
    fn semantic_search_ranks_matching_chunk_first() {
        let db_path = temp_db_path("semantic_rank");
        let workspace_path = "/tmp/test_workspace";
        let conn = Connection::open(&db_path).unwrap();
        ensure_search_tables(&conn).unwrap();

        let chunks = vec![
            ("src/a.rs", 1usize, 2usize, "apple logic"),
            ("src/b.rs", 1usize, 2usize, "banana logic"),
            ("src/c.rs", 5usize, 8usize, "cherry logic"),
        ];

        for (file_path, start_line, end_line, content) in &chunks {
            let embedding = fake_embed(content).unwrap();
            conn.execute(
                "INSERT INTO code_chunks
                 (workspace_path, file_path, start_line, end_line, content, content_hash, embedding, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    workspace_path,
                    file_path,
                    start_line,
                    end_line,
                    content,
                    hash_content(content),
                    embedding_to_blob(&embedding),
                    0i64,
                ],
            )
            .unwrap();
        }
        drop(conn);

        let results = semantic_search_with_embed_fn(
            &db_path,
            workspace_path,
            "apple logic",
            fake_embed,
            2,
        )
        .unwrap();

        assert_eq!(results.len(), 2);
        assert_eq!(results[0].file_path, "src/a.rs");
        assert!((results[0].score - 1.0).abs() < 1e-5);
        assert!(results[0].score >= results[1].score);

        let _ = std::fs::remove_file(&db_path);
    }
}
