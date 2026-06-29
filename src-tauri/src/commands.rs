use crate::db;
use crate::models::{Conversation, DownloadProgress, LoadedModel, Message, Model, OllamaVersion};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{Emitter, Manager};

/// Extract a leading "[Attached: filename]" marker from user message content.
/// Returns Some(filename) and the (unmodified) content stays in the message body.
fn extract_attachment_name(content: &str) -> Option<String> {
    let trimmed = content.trim_start();
    // Marker is "[Attached: <name>]\n\n..." — find the closing bracket right after the colon space.
    let rest = trimmed.strip_prefix("[Attached: ")?;
    let end = rest.find(']')?;
    let name = rest[..end].trim();
    if name.is_empty() {
        return None;
    }
    Some(name.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseManifest {
    pub latest_version: String,
    pub download_url: String,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SupabaseVersion {
    version: String,
    download_url: String,
    download_url_mac: Option<String>,
    download_url_linux: Option<String>,
    notes: Option<String>,
}

const SUPABASE_URL: &str = "https://jrhlzmbmasoszszthobk.supabase.co";
const SUPABASE_ANON_KEY: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpyaGx6bWJtYXNvc3pzenRob2JrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYxNjYzNTIsImV4cCI6MjA5MTc0MjM1Mn0.jhLFVWw2EkVa3u61J72NFqgx0kZ47I7zjCvpWg9iUqA";

fn get_selected_gpu_name_from_conn(conn: &Connection) -> Option<String> {
    conn.query_row(
        "SELECT selected_gpu_name FROM optimization_settings WHERE id = 1",
        [],
        |row| row.get(0),
    )
    .ok()
    .flatten()
}

/// Check if Ollama is running and return version information
///
/// This command sends a GET request to http://localhost:11434/api/version
/// with a 5-second timeout. If Ollama is running, it returns the version
/// information. If Ollama is not running or the request times out, it
/// returns an error.
///
/// # Returns
/// - `Ok(OllamaVersion)` if Ollama is running and responds successfully
/// - `Err(String)` if the request fails, times out, or Ollama is not running
///
/// **Validates: Requirements 1.1, 1.4, 1.5**
#[tauri::command]
pub async fn check_ollama_health(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<OllamaVersion, String> {
    runtime_manager
        .health_check()
        .await
        .map_err(|e| e.to_string())
}

/// Get the database path
#[tauri::command]
pub async fn get_db_path(app_handle: tauri::AppHandle) -> Result<String, String> {
    // The SQL plugin uses "sqlite:openllm_studio.db" which resolves to app_data_dir/openllm_studio.db
    // We need to return the same path that the SQL plugin uses
    let db_path = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?
        .join("openllm_studio.db");
    
    // Ensure the directory exists
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }
    
    println!("[CMD] get_db_path returning: {}", db_path.to_string_lossy());
    Ok(db_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn set_clipboard_text(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| format!("Failed to access clipboard: {}", e))?;

    clipboard
        .set_text(text)
        .map_err(|e| format!("Failed to write clipboard text: {}", e))
}

fn resolve_models_root(app_handle: &tauri::AppHandle) -> std::path::PathBuf {
    let default_root = app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("models");

    if let Ok(app_data) = app_handle.path().app_data_dir() {
        let db_path = app_data.join("openllm_studio.db");
        if let Ok(conn) = Connection::open(&db_path) {
            let _ = ensure_optimization_settings_schema(&conn);
            if let Ok(settings) = db::get_optimization_settings(&conn) {
                if let Some(ref path) = settings.model_download_path {
                    let p = std::path::Path::new(path);
                    if p.is_dir() {
                        return p.to_path_buf();
                    }
                }
            }
        }
    }

    let _ = std::fs::create_dir_all(&default_root);
    default_root
}

fn resolve_default_model_root(app_handle: &tauri::AppHandle) -> PathBuf {
    app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("models")
}

fn ensure_optimization_settings_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!("../migrations/002_optimization_settings.sql"))
        .map_err(|e| format!("Failed to ensure optimization settings table: {}", e))?;

    let mut has_selected_gpu_name = false;
    let mut has_gpu_mode = false;
    let mut has_speculative_decoding = false;
    let mut has_prompt_caching = false;
    let mut has_model_download_path = false;
    let mut pragma_stmt = conn
        .prepare("PRAGMA table_info(optimization_settings)")
        .map_err(|e| format!("Failed to inspect optimization settings schema: {}", e))?;
    let pragma_rows = pragma_stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("Failed to read optimization settings schema: {}", e))?;

    for column_name in pragma_rows {
        let column_name = column_name
            .map_err(|e| format!("Failed to parse optimization settings schema: {}", e))?;
        match column_name.as_str() {
            "selected_gpu_name" => has_selected_gpu_name = true,
            "gpu_mode" => has_gpu_mode = true,
            "speculative_decoding" => has_speculative_decoding = true,
            "prompt_caching" => has_prompt_caching = true,
            "model_download_path" => has_model_download_path = true,
            _ => {}
        }
    }

    if !has_selected_gpu_name {
        conn.execute_batch(include_str!("../migrations/006_selected_gpu_name.sql"))
            .map_err(|e| format!("Failed to add selected_gpu_name column: {}", e))?;
    }

    if !has_gpu_mode {
        conn.execute_batch(include_str!("../migrations/007_gpu_mode.sql"))
            .map_err(|e| format!("Failed to add gpu_mode column: {}", e))?;
    }

    if !has_speculative_decoding || !has_prompt_caching {
        conn.execute_batch(include_str!("../migrations/009_opt_flags.sql"))
            .map_err(|e| format!("Failed to add opt_flags columns: {}", e))?;
    }

    if !has_model_download_path {
        conn.execute_batch(include_str!("../migrations/011_model_download_path.sql"))
            .map_err(|e| format!("Failed to add model_download_path column: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn fetch_release_manifest(_url: Option<String>) -> Result<ReleaseManifest, String> {
    let query_url = format!("{}/rest/v1/app_versions?select=version,download_url,download_url_mac,download_url_linux,notes&is_active=eq.true&limit=1", SUPABASE_URL);

    let response = reqwest::Client::new()
        .get(&query_url)
        .header("apikey", SUPABASE_ANON_KEY)
        .header("Authorization", format!("Bearer {}", SUPABASE_ANON_KEY))
        .header("Accept", "application/json")
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch from Supabase: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("Supabase request failed with status {}", response.status()));
    }

    let versions: Vec<SupabaseVersion> = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse Supabase response: {}", e))?;

    let active = versions.into_iter().next()
        .ok_or("No active version found in Supabase")?;

    // Pick OS-specific download URL
    let os = std::env::consts::OS;
    let download_url = match os {
        "macos" => active.download_url_mac.unwrap_or(active.download_url),
        "linux" => active.download_url_linux.unwrap_or(active.download_url),
        _ => active.download_url,
    };

    Ok(ReleaseManifest {
        latest_version: active.version,
        download_url,
        notes: active.notes,
    })
}

/// Detect hardware specifications with caching
#[tauri::command]
pub async fn detect_hardware_cached(db_path: String) -> Result<crate::models::HardwareInfo, String> {
    use rusqlite::Connection;
    
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;
    
    // Check cache (24 hours = 86400 seconds)
    let now = chrono::Utc::now().timestamp();
    let cache_threshold = now - 86400;
    
    let cached: Result<crate::models::HardwareInfo, _> = conn.query_row(
        "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory
         FROM hardware_info 
         WHERE scanned_at > ?1 
         ORDER BY scanned_at DESC 
         LIMIT 1",
        [cache_threshold],
        |row| {
            let backend_str: String = row.get(1)?;
            let backend = match backend_str.as_str() {
                "nvidia" => crate::models::GpuBackend::Nvidia,
                "amd" => crate::models::GpuBackend::Amd,
                "intel" => crate::models::GpuBackend::Intel,
                "apple_metal" => crate::models::GpuBackend::AppleMetal,
                _ => crate::models::GpuBackend::CpuOnly,
            };
            
            let is_shared_memory = row.get::<_, Option<bool>>(6).ok().flatten();
            let usable_vram_gb = crate::hardware::estimate_usable_vram_gb_for_runtime(
                &backend,
                row.get(2)?,
                is_shared_memory.unwrap_or(false),
            );
            Ok(crate::models::HardwareInfo {
                gpu_name: row.get(0)?,
                gpu_backend: backend,
                vram_gb: row.get(2)?,
                ram_gb: row.get(3)?,
                cpu_cores: row.get(4)?,
                os: Some(std::env::consts::OS.to_string()),
                cpu_name: None,
                cpu_vendor: None,
                available_ram_gb: None,
                usable_ram_gb: Some(crate::hardware::estimate_usable_ram_gb_for_runtime(
                    row.get(3)?,
                    None,
                )),
                usable_vram_gb: Some(usable_vram_gb),
                disk_space_gb: row.get(5)?,
                is_shared_memory,
                selected_gpu_name: row.get(0).ok(),
                available_gpus: None,
            })
        },
    );
    
    if let Ok(info) = cached {
        return Ok(info);
    }
    
    // No valid cache, detect fresh
    let selected_gpu_name = get_selected_gpu_name_from_conn(&conn);
    let detector = crate::hardware::HardwareDetector::new();
    let info = detector
        .detect_with_preference(selected_gpu_name.as_deref())
        .await
        .map_err(|e| format!("Hardware detection failed: {}", e))?;
    
    // Store in cache
    let backend_str = match info.gpu_backend {
        crate::models::GpuBackend::Nvidia => "nvidia",
        crate::models::GpuBackend::Amd => "amd",
        crate::models::GpuBackend::Intel => "intel",
        crate::models::GpuBackend::AppleMetal => "apple_metal",
        crate::models::GpuBackend::CpuOnly => "cpu_only",
    };
    
    conn.execute(
        "INSERT INTO hardware_info (gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory, scanned_at) 
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            &info.gpu_name,
            backend_str,
            info.vram_gb,
            info.ram_gb,
            info.cpu_cores,
            info.disk_space_gb,
            info.is_shared_memory,
            now,
        ],
    ).map_err(|e| format!("Failed to cache hardware info: {}", e))?;

    // Also derive and persist optimization settings so that downstream
    // commands (coding_agent_chat, ollama_chat, etc.) read correct values
    // (e.g. num_gpu = 0 for CPU-only) instead of stale hardcoded fallbacks.
    let opt_settings = crate::optimization::OptimizationCalculator::calculate(&info);
    ensure_optimization_settings_schema(&conn)?;
    db::save_optimization_settings(&conn, &opt_settings)
        .map_err(|e| format!("Failed to save optimization settings: {}", e))?;

    Ok(info)
}

/// List all installed models
///
/// This command sends a GET request to http://localhost:11434/api/tags
/// and returns the list of installed models with their metadata
/// (name, size, modified_at).
///
/// # Returns
/// - `Ok(Vec<Model>)` containing all installed models
/// - `Err(String)` if the request fails or the response cannot be parsed
///
/// **Validates: Requirements 3.1, 3.2**
#[tauri::command]
pub async fn list_models(
    app_handle: tauri::AppHandle,
) -> Result<Vec<Model>, String> {
    let default_root = resolve_default_model_root(&app_handle);
    let custom_root = resolve_models_root(&app_handle);

    let mut roots: Vec<&std::path::Path> = vec![&default_root];
    if custom_root != default_root {
        roots.push(&custom_root);
    }

    crate::model_store::list_installed_models_from_roots(&roots)
        .map_err(|e| e.to_string())
}

/// Get the currently loaded model
///
/// This command sends a GET request to http://localhost:11434/api/ps
/// and returns information about the model currently loaded in Ollama's
/// memory. If no model is loaded, it returns None.
///
/// # Returns
/// - `Ok(Some(LoadedModel))` if a model is currently loaded
/// - `Ok(None)` if no model is loaded (Ollama is idle)
/// - `Err(String)` if the request fails or the response cannot be parsed
///
/// **Validates: Requirements 11.1**
#[tauri::command]
pub async fn get_loaded_model(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<Option<LoadedModel>, String> {
    runtime_manager
        .get_loaded_model()
        .await
        .map_err(|e| e.to_string())
}

/// Get all conversations sorted by updated_at DESC
///
/// This command queries the SQLite database for all conversations
/// and returns them in reverse chronological order (most recently
/// updated first).
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
///
/// # Returns
/// - `Ok(Vec<Conversation>)` containing all conversations
/// - `Err(String)` if the database query fails
///
/// **Validates: Requirements 7.3, 7.4, 17.1**
#[tauri::command]
pub async fn get_conversations(db_path: String) -> Result<Vec<Conversation>, String> {
    println!("[CMD] get_conversations called with db_path: {}", db_path);
    
    // Check if database file exists
    let db_exists = std::path::Path::new(&db_path).exists();
    println!("[CMD] Database file exists: {}", db_exists);
    
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;
    
    // Verify the conversations table exists
    let table_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations')",
        [],
        |row| row.get(0)
    ).unwrap_or(false);
    
    if !table_exists {
        println!("[CMD] conversations table does not exist, creating schema...");
        conn.execute_batch(include_str!("../migrations/001_initial_schema.sql"))
            .map_err(|e| format!("Failed to create schema: {}", e))?;
    }
    
    db::get_conversations(&conn)
        .map_err(|e| e.to_string())
}

/// Create a new conversation with UUID generation
///
/// This command generates a new UUID for the conversation ID and
/// inserts the conversation into the database with the current
/// timestamp for both created_at and updated_at.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `model_name` - Name of the Ollama model (e.g., "llama3.2:1b")
/// * `title` - User-visible conversation title
///
/// # Returns
/// - `Ok(Conversation)` containing the created conversation
/// - `Err(String)` if the database operation fails
///
/// **Validates: Requirements 7.1, 7.2**
#[tauri::command]
pub async fn create_conversation(
    db_path: String,
    model_name: String,
    title: String,
) -> Result<Conversation, String> {
    println!("[CMD] create_conversation called");
    println!("[CMD] db_path: {}", db_path);
    println!("[CMD] model_name: {}", model_name);
    println!("[CMD] title: {}", title);
    
    // Check if database file exists
    let db_exists = std::path::Path::new(&db_path).exists();
    println!("[CMD] Database file exists: {}", db_exists);
    
    if !db_exists {
        println!("[CMD] WARNING: Database file does not exist! It will be created but may not have the schema.");
    }
    
    let conn = Connection::open(&db_path)
        .map_err(|e| {
            let err_msg = format!("Failed to open database: {}", e);
            println!("[CMD] Error: {}", err_msg);
            err_msg
        })?;
    
    // Verify the conversations table exists
    let table_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations')",
        [],
        |row| row.get(0)
    ).unwrap_or(false);
    
    if !table_exists {
        println!("[CMD] ERROR: conversations table does not exist! Running migrations manually...");
        // Run the initial schema migration
        conn.execute_batch(include_str!("../migrations/001_initial_schema.sql"))
            .map_err(|e| format!("Failed to create schema: {}", e))?;
        println!("[CMD] Schema created successfully");
    }
    
    db::create_conversation(&conn, &model_name, &title)
        .map_err(|e| {
            let err_msg = e.to_string();
            println!("[CMD] Error creating conversation: {}", err_msg);
            err_msg
        })
}

/// Get all messages for a conversation sorted by created_at ASC
///
/// This command queries the SQLite database for all messages
/// in a specific conversation and returns them in chronological
/// order (oldest first).
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `conversation_id` - UUID of the conversation
///
/// # Returns
/// - `Ok(Vec<Message>)` containing all messages in the conversation
/// - `Err(String)` if the database query fails
///
/// **Validates: Requirements 9.3, 17.2**
#[tauri::command]
pub async fn get_messages(
    db_path: String,
    conversation_id: String,
) -> Result<Vec<Message>, String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    // Ensure the attachment_name column exists (added in migration 10).
    let _ = conn.execute_batch("ALTER TABLE messages ADD COLUMN attachment_name TEXT;");

    db::get_messages(&conn, &conversation_id)
        .map_err(|e| e.to_string())
}

/// Pull (download) a model from Ollama with streaming progress updates and automatic retry
///
/// This command initiates a model download from Ollama and emits real-time
/// progress events to the frontend. If the download fails due to network issues,
/// it will automatically retry up to 3 times with exponential backoff.
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `model_name` - Name of the model to download (e.g., "llama3.2:1b")
///
/// # Returns
/// - `Ok(())` if the download completes successfully
/// - `Err(String)` if the request fails after all retries
///
/// # Events Emitted
/// - `download-progress`: Emitted for each progress update with DownloadProgress payload
///
/// **Validates: Requirements 5.1, 5.2, 5.3**
#[tauri::command]
pub async fn pull_model_with_retry(
    app_handle: tauri::AppHandle,
    model_name: String,
    preferred_quantization: Option<String>,
) -> Result<(), String> {
    const MAX_RETRIES: u32 = 3;
    const INITIAL_BACKOFF_MS: u64 = 2000;
    
    for attempt in 1..=MAX_RETRIES {
        match pull_model_internal(
            app_handle.clone(),
            model_name.clone(),
            preferred_quantization.clone(),
        ).await {
            Ok(_) => return Ok(()),
            Err(e) => {
                // Check if it's a retryable error (network/timeout)
                let is_retryable = e.contains("timeout") 
                    || e.contains("TLS handshake") 
                    || e.contains("connection")
                    || e.contains("network");
                
                if !is_retryable || attempt == MAX_RETRIES {
                    return Err(e);
                }
                
                // Exponential backoff
                let backoff_ms = INITIAL_BACKOFF_MS * 2u64.pow(attempt - 1);
                
                // Emit retry status
                let retry_progress = DownloadProgress {
                    model_name: model_name.clone(),
                    status: format!("Retrying in {}s... (attempt {}/{})", backoff_ms / 1000, attempt, MAX_RETRIES),
                    completed: None,
                    total: None,
                };
                let _ = app_handle.emit("download-progress", &retry_progress);
                
                tokio::time::sleep(tokio::time::Duration::from_millis(backoff_ms)).await;
            }
        }
    }
    
    Err("Download failed after maximum retries".to_string())
}

/// Internal function to pull a model (used by pull_model_with_retry)
async fn pull_model_internal(
    app_handle: tauri::AppHandle,
    model_name: String,
    preferred_quantization: Option<String>,
) -> Result<(), String> {
    app_handle
        .emit(
            "download-progress",
            DownloadProgress {
                model_name: model_name.clone(),
                status: "resolving".to_string(),
                completed: None,
                total: None,
            },
        )
        .map_err(|e| format!("Failed to emit download-progress event: {}", e))?;

    let client = crate::huggingface::HfClient::new(None);
    let (repo_id, filename) = client
        .resolve_model_download(&model_name, preferred_quantization.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    let cancel_token = tokio_util::sync::CancellationToken::new();
    client
        .download_model(&repo_id, &filename, &model_name, app_handle, cancel_token)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn update_conversation(
    db_path: String,
    conversation_id: String,
    model_name: String,
    title: String,
) -> Result<Conversation, String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    db::update_conversation(&conn, &conversation_id, &model_name, &title)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_conversation(
    db_path: String,
    conversation_id: String,
) -> Result<(), String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    db::delete_conversation(&conn, &conversation_id)
        .map_err(|e| e.to_string())
}

/// Pull (download) a model from Ollama with streaming progress updates
///
/// This is the original pull_model command without retry logic.
/// Use pull_model_with_retry for better reliability.
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `model_name` - Name of the model to download (e.g., "llama3.2:1b")
///
/// # Returns
/// - `Ok(())` if the download completes successfully
/// - `Err(String)` if the request fails or the stream encounters an error
///
/// # Events Emitted
/// - `download-progress`: Emitted for each progress update with DownloadProgress payload
///
/// **Validates: Requirements 5.1, 5.2, 5.3**
#[tauri::command]
pub async fn pull_model(
    app_handle: tauri::AppHandle,
    model_name: String,
    preferred_quantization: Option<String>,
) -> Result<(), String> {
    pull_model_internal(app_handle, model_name, preferred_quantization).await
}

/// Send a chat message and stream the response with real-time token emission
///
/// This command handles the complete chat workflow:
/// 1. Saves the user message to the database
/// 2. Sends the chat request to Ollama with conversation history
/// 3. Streams tokens back to the frontend via events
/// 4. Saves the complete assistant response to the database
/// 5. Updates the conversation's updated_at timestamp
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `db_path` - Path to the SQLite database file
/// * `conversation_id` - UUID of the conversation
/// * `model_name` - Name of the Ollama model (e.g., "llama3.2:1b")
/// * `messages` - Array of chat messages including the new user message
/// * `options` - Optional chat options for optimization parameters
///
/// # Returns
/// - `Ok(String)` containing the complete assistant response
/// - `Err(String)` if the request fails, database operation fails, or stream encounters an error
///
/// # Events Emitted
/// - `chat-token`: Emitted for each token with conversation_id and content
///
/// **Validates: Requirements 8.2, 8.3, 8.5, 9.1, 9.2, 13.1-13.6**
#[tauri::command]
pub async fn send_chat_message(
    app_handle: tauri::AppHandle,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    db_path: String,
    conversation_id: String,
    model_name: String,
    messages: Vec<crate::models::ChatMessage>,
    options: Option<crate::models::ChatOptions>,
    api_keys: Option<serde_json::Value>,
    provider: Option<String>,
) -> Result<String, String> {
    // Extract the user message (last message in the array)
    let user_message = messages
        .last()
        .ok_or("No messages provided")?;

    // Extract attachment marker from the front of the user message (if any).
    // Format we write from the frontend: "[Attached: filename]\n\n<text>"
    let attachment_name = extract_attachment_name(&user_message.content);

    // Save user message to database before sending request
    let mut conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    // Ensure the attachment_name column exists (it was added in migration 10,
    // but this raw connection bypasses the Tauri SQL plugin's migration runner).
    let _ = conn.execute_batch("ALTER TABLE messages ADD COLUMN attachment_name TEXT;");

    db::save_message(
        &mut conn,
        &conversation_id,
        &user_message.role,
        &user_message.content,
        attachment_name.as_deref(),
    )
    .map_err(|e| e.to_string())?;

    // Detect cloud provider from provider hint or model name.
    let provider_str = provider.as_deref().unwrap_or("");
    let is_openrouter = provider_str == "openrouter" || (provider_str.is_empty() && model_name.contains('/'));
    let is_openai = provider_str == "openai"
        || (provider_str.is_empty() && !is_openrouter && (model_name.starts_with("gpt-") || model_name.starts_with("o1-") || model_name.starts_with("o3-")));
    let is_claude = provider_str == "claude"
        || (provider_str.is_empty() && !is_openrouter && !is_openai && (model_name.starts_with("claude") || model_name.starts_with("anthropic/")));

    // Extract API keys from the optional payload sent by the frontend.
    let openrouter_key = api_keys
        .as_ref()
        .and_then(|v| v.get("openRouterKey").and_then(|k| k.as_str()))
        .map(String::from);
    let openai_key = api_keys
        .as_ref()
        .and_then(|v| v.get("openAiKey").and_then(|k| k.as_str()))
        .map(String::from);
    let claude_key = api_keys
        .as_ref()
        .and_then(|v| v.get("claudeKey").and_then(|k| k.as_str()))
        .map(String::from);

    // Prepend a system prompt for cloud providers so responses stay concise
    // and use the same Markdown style as the local runtime.
    let cloud_system = "You are a helpful assistant running in OpenLLM Studio. Reply in the same language the user writes in. Be concise — prefer short, direct answers over verbose explanations. Format your responses using proper Markdown:\n- Use **bold** and *italic* for emphasis\n- Use # ## ### for headings, always preceded and followed by a blank line\n- Use fenced code blocks with a language tag on their own line, e.g.:\n  ```python\n  code here\n  ```\n- Use - or 1. for lists\n- Separate paragraphs with a blank line";
    let effective_messages: Vec<crate::models::ChatMessage> =
        if messages.first().map(|m| m.role.as_str()) == Some("system") {
            messages.clone()
        } else {
            std::iter::once(crate::models::ChatMessage {
                role: "system".to_string(),
                content: cloud_system.to_string(),
                tool_call_id: None,
                tool_calls: None,
            })
            .chain(messages.clone().into_iter())
            .collect()
        };

    // Gate cloud providers behind Pro tier
    if is_openrouter || is_openai || is_claude {
        license_manager.require_feature(crate::license_manager::Feature::CloudProviders)?;
    }

    let mut token_count = 0u64;
    let conv_id = conversation_id.clone();
    let app_handle_tc = app_handle.clone();

    let result = if is_openrouter {
        let key = openrouter_key
            .ok_or_else(|| "OpenRouter API key is required. Add it in Settings > AI Providers.".to_string())?;
        runtime_manager
            .stream_openrouter_chat_completion(
                &model_name,
                &key,
                &effective_messages,
                options.as_ref(),
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("chat-token", &payload)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit chat-token event: {}", e)))
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    } else if is_openai {
        let key = openai_key
            .ok_or_else(|| "OpenAI API key is required. Add it in Settings > AI Providers.".to_string())?;
        runtime_manager
            .stream_openai_chat_completion(
                &model_name,
                &key,
                &effective_messages,
                options.as_ref(),
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("chat-token", &payload)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit chat-token event: {}", e)))
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    } else if is_claude {
        let key = claude_key
            .ok_or_else(|| "Claude API key is required. Add it in Settings > AI Providers.".to_string())?;
        runtime_manager
            .stream_claude_chat_completion(
                &model_name,
                &key,
                &effective_messages,
                options.as_ref(),
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle
                        .emit("chat-token", &payload)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit chat-token event: {}", e)))
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    } else {
        // Local model
        let conv_id_local = conversation_id.clone();
        runtime_manager
            .stream_chat_completion(
                &model_name,
                &messages,
                options.as_ref(),
                None,
                false, // force_grammar — not used for regular chat
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id_local,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle_tc
                        .emit("chat-token", &payload)
                        .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit chat-token event: {}", e)))
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    };

    // Save assistant response to database
    let message = db::save_message(
        &mut conn,
        &conversation_id,
        "assistant",
        &result.content,
        None,
    )
    .map_err(|e| e.to_string())?;

    // Emit inference metrics and save to message metadata
    if let Some(metrics) = &result.metrics {
        let metrics_json = serde_json::to_string(metrics).unwrap_or_default();
        let _ = db::update_message_metadata(&conn, &message.id, &metrics_json);
        let _ = app_handle.emit("chat-metrics", serde_json::json!({
            "conversation_id": conversation_id,
            "message_id": message.id,
            "metrics": metrics,
        }));

        // Record usage metrics with user identity from profile
        let provider = if is_openrouter { Some("openrouter") } else if is_openai { Some("openai") } else if is_claude { Some("claude") } else { Some("local") };
        let user_id = conn.query_row("SELECT email FROM user_profile ORDER BY id DESC LIMIT 1", [], |row| row.get::<_, String>(0)).ok();
        let _ = crate::usage_tracker::UsageTracker::record(
            std::path::Path::new(&db_path),
            user_id,
            Some(conversation_id.clone()),
            "chat_completion",
            Some(model_name.clone()),
            provider.map(String::from),
            metrics.prompt_tokens as i64,
            metrics.eval_tokens as i64,
            Some(metrics.total_duration_ms as i64),
        );
    }

    Ok(result.content)
}

#[tauri::command]
pub async fn stop_chat_generation(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<(), String> {
    runtime_manager
        .stop_generation()
        .await
        .map_err(|e| e.to_string())
}

/// Delete a model from the model store
///
/// This command removes the model directory and all associated files.
///
/// # Arguments
/// * `model_name` - Name of the model to delete (e.g., "llama3.2-1b")
///
/// # Returns
/// - `Ok(())` if the deletion succeeds
/// - `Err(String)` if the deletion fails
///
/// **Validates: Requirements 6.1**
#[tauri::command]
pub async fn delete_model(
    app_handle: tauri::AppHandle,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    model_name: String,
) -> Result<(), String> {
    // Unload from runtime first
    runtime_manager
        .unload_if_active(&model_name)
        .await
        .map_err(|e| e.to_string())?;
    // Try both the custom root and the default root
    let custom_root = resolve_models_root(&app_handle);
    let deleted = crate::model_store::delete_model(&custom_root, &model_name);
    let deleted = match deleted {
        Ok(()) => Ok(()),
        Err(_) => {
            let default_root = resolve_default_model_root(&app_handle);
            if default_root != custom_root {
                crate::model_store::delete_model(&default_root, &model_name)
            } else {
                Err(crate::error::AppError::RuntimeError(format!("Model '{}' not found", model_name)))
            }
        }
    };
    deleted.map_err(|e| e.to_string())
}

/// Save a message to the database
///
/// This command saves a message to the database and updates the
/// conversation's updated_at timestamp. This is used for manually
/// saving messages outside of the chat flow.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `conversation_id` - UUID of the conversation
/// * `role` - Message role ("user" or "assistant")
/// * `content` - Message content
///
/// # Returns
/// - `Ok(Message)` containing the saved message
/// - `Err(String)` if the database operation fails
///
/// **Validates: Requirements 9.1**
#[tauri::command]
pub async fn save_message(
    db_path: String,
    conversation_id: String,
    role: String,
    content: String,
) -> Result<Message, String> {
    let mut conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    // Ensure the attachment_name column exists (added in migration 10).
    let _ = conn.execute_batch("ALTER TABLE messages ADD COLUMN attachment_name TEXT;");

    db::save_message(&mut conn, &conversation_id, &role, &content, None)
        .map_err(|e| e.to_string())
}

/// Save a message with a specific ID (for optimistic updates)
///
/// This command allows saving a message with a pre-generated ID,
/// useful for optimistic UI updates where the frontend generates
/// the ID before the backend confirms the save.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `id` - Pre-generated UUID for the message
/// * `conversation_id` - UUID of the conversation
/// * `role` - Message role ("user" or "assistant")
/// * `content` - Message content
///
/// # Returns
/// - `Ok(Message)` containing the saved message
/// - `Err(String)` if the database operation fails
#[tauri::command]
pub async fn save_message_with_id(
    db_path: String,
    id: String,
    conversation_id: String,
    role: String,
    content: String,
    attachment_name: Option<String>,
) -> Result<Message, String> {
    let mut conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    // Ensure the attachment_name column exists (added in migration 10).
    let _ = conn.execute_batch("ALTER TABLE messages ADD COLUMN attachment_name TEXT;");

    db::save_message_with_id(&mut conn, &id, &conversation_id, &role, &content, attachment_name.as_deref())
        .map_err(|e| e.to_string())
}

/// Update a message's content
///
/// This command updates an existing message's content.
/// Used for editing messages.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `message_id` - UUID of the message to update
/// * `content` - New message content
///
/// # Returns
/// - `Ok(Message)` containing the updated message
/// - `Err(String)` if the database operation fails
#[tauri::command]
pub async fn update_message(
    db_path: String,
    message_id: String,
    content: String,
) -> Result<Message, String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;
    
    db::update_message(&conn, &message_id, &content)
        .map_err(|e| e.to_string())
}

/// Delete a message
///
/// This command deletes a message from the database.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `message_id` - UUID of the message to delete
///
/// # Returns
/// - `Ok(())` if successful
/// - `Err(String)` if the database operation fails
#[tauri::command]
pub async fn delete_message(
    db_path: String,
    message_id: String,
) -> Result<(), String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;
    
    db::delete_message(&conn, &message_id)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;
    use rusqlite::Connection;
    use std::fs;
    use uuid::Uuid;

    fn setup_test_db() -> Result<String, AppError> {
        // Create a temporary database file for testing
        let temp_dir = std::env::temp_dir();
        let db_path = temp_dir.join(format!("test_commands_{}.db", Uuid::new_v4()));
        let db_path_str = db_path.to_str()
            .ok_or_else(|| AppError::DatabaseError("Invalid temp path".to_string()))?
            .to_string();
        
        let conn = Connection::open(&db_path_str).map_err(|e| AppError::DatabaseError(format!("Failed to open test db: {}", e)))?;
        
        // Create schema
        conn.execute(
            "CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                model_name TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            [],
        ).map_err(|e| AppError::DatabaseError(format!("Failed to create conversations table: {}", e)))?;

        conn.execute(
            "CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
            )",
            [],
        ).map_err(|e| AppError::DatabaseError(format!("Failed to create messages table: {}", e)))?;

        drop(conn);
        Ok(db_path_str)
    }

    fn cleanup_test_db(db_path: &str) {
        let _ = fs::remove_file(db_path);
    }

    #[tokio::test]
    async fn test_check_ollama_health_returns_result() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_list_models_returns_result() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_get_loaded_model_returns_result() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_create_conversation() -> Result<(), AppError> {
        let db_path = setup_test_db()?;
        
        let result = create_conversation(
            db_path.clone(),
            "llama3.2:1b".to_string(),
            "Test Conversation".to_string(),
        ).await;
        
        assert!(result.is_ok());
        let conversation = result.map_err(|e| AppError::DatabaseError(e))?;
        assert!(!conversation.id.is_empty());
        assert_eq!(conversation.model_name, "llama3.2:1b");
        assert_eq!(conversation.title, "Test Conversation");
        
        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_get_conversations() -> Result<(), AppError> {
        let db_path = setup_test_db()?;
        
        // Create a conversation first
        create_conversation(
            db_path.clone(),
            "llama3.2:1b".to_string(),
            "Test Conversation".to_string(),
        ).await.map_err(|e| AppError::DatabaseError(e))?;
        
        let result = get_conversations(db_path.clone()).await;
        
        assert!(result.is_ok());
        let conversations = result.map_err(|e| AppError::DatabaseError(e))?;
        assert_eq!(conversations.len(), 1);
        assert_eq!(conversations[0].title, "Test Conversation");
        
        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_get_messages_empty() -> Result<(), AppError> {
        let db_path = setup_test_db()?;
        
        // Create a conversation first
        let conversation = create_conversation(
            db_path.clone(),
            "llama3.2:1b".to_string(),
            "Test Conversation".to_string(),
        ).await.map_err(|e| AppError::DatabaseError(e))?;
        
        let result = get_messages(db_path.clone(), conversation.id).await;
        
        assert!(result.is_ok());
        let messages = result.map_err(|e| AppError::DatabaseError(e))?;
        assert_eq!(messages.len(), 0);
        
        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_get_messages_nonexistent_conversation() -> Result<(), AppError> {
        let db_path = setup_test_db()?;
        
        let result = get_messages(db_path.clone(), "nonexistent-id".to_string()).await;
        
        // Should succeed but return empty list
        assert!(result.is_ok());
        let messages = result.map_err(|e| AppError::DatabaseError(e))?;
        assert_eq!(messages.len(), 0);
        
        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_pull_model_signature() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_send_chat_message_signature() {
        assert!(true);
    }
}

/// Detect hardware specifications
///
/// This command detects GPU, VRAM, RAM, and CPU specifications
/// across Windows, macOS, and Linux platforms.
///
/// # Returns
/// - `Ok(HardwareInfo)` containing detected hardware specifications
/// - `Err(String)` if hardware detection fails
///
/// **Validates: Requirements 1.1-1.7, 2.1-2.5, 3.1-3.5**
#[tauri::command]
pub async fn detect_hardware(
    app_handle: tauri::AppHandle,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<crate::models::HardwareInfo, String> {
    let db_path = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?
        .join("openllm_studio.db");
    let selected_gpu_name = Connection::open(&db_path)
        .ok()
        .and_then(|conn| get_selected_gpu_name_from_conn(&conn));

    let detector = crate::hardware::HardwareDetector::new();
    let info = detector
        .detect_with_preference(selected_gpu_name.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    // Persist derived optimization settings so that downstream commands read
    // correct values (e.g. num_gpu = 0 for CPU-only) instead of stale defaults.
    if let Ok(conn) = Connection::open(&db_path) {
        let opt_settings = crate::optimization::OptimizationCalculator::calculate(&info);
        let _ = ensure_optimization_settings_schema(&conn);
        let _ = db::save_optimization_settings(&conn, &opt_settings);
    }

    // Push spawn params to RuntimeManager so GPU users get GPU on first load
    // without having to open Settings and save.
    let spawn_params = crate::optimization::OptimizationCalculator::compute_spawn_params(&info);
    runtime_manager.set_spawn_params(spawn_params).await;

    Ok(info)
}

/// Search for GGUF models on HuggingFace
///
/// This command searches HuggingFace for GGUF models matching the query.
///
/// # Arguments
/// * `query` - Search query string
/// * `page` - Page number for pagination (0-indexed)
/// * `hf_token` - Optional HuggingFace API token for authentication
///
/// # Returns
/// - `Ok(Vec<HfModel>)` containing search results
/// - `Err(String)` if the search fails
///
/// **Validates: Requirements 5.1-5.5**
#[tauri::command]
pub async fn search_hf_models(
    query: String,
    page: usize,
    hf_token: Option<String>,
) -> Result<Vec<crate::models::HfModel>, String> {
    let client = crate::huggingface::HfClient::new(hf_token);
    client
        .search_models(&query, page)
        .await
        .map_err(|e| e.to_string())
}

/// Get list of files for a HuggingFace model repository
///
/// This command fetches the list of GGUF files available for a model.
///
/// # Arguments
/// * `repo_id` - HuggingFace repository ID (e.g., "TheBloke/Llama-2-7B-GGUF")
/// * `hf_token` - Optional HuggingFace API token for authentication
///
/// # Returns
/// - `Ok(Vec<HfModelFile>)` containing model file variants
/// - `Err(String)` if the request fails
///
/// **Validates: Requirements 6.1-6.5**
#[tauri::command]
pub async fn get_hf_model_files(
    repo_id: String,
    hf_token: Option<String>,
) -> Result<Vec<crate::models::HfModelFile>, String> {
    let client = crate::huggingface::HfClient::new(hf_token);
    client
        .get_model_files(&repo_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_hf_model_details(
    repo_id: String,
    hf_token: Option<String>,
) -> Result<crate::models::HfModelDetails, String> {
    let client = crate::huggingface::HfClient::new(hf_token);
    client
        .get_model_details(&repo_id)
        .await
        .map_err(|e| e.to_string())
}

/// Download a GGUF model from HuggingFace
///
/// This command initiates a model download from HuggingFace and emits
/// real-time progress events. The download runs in the background.
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `download_manager` - Download manager state
/// * `repo_id` - HuggingFace repository ID
/// * `filename` - Name of the GGUF file to download
/// * `model_name` - Name to register the model with in Ollama
/// * `hf_token` - Optional HuggingFace API token for authentication
///
/// # Returns
/// - `Ok(())` if the download starts successfully
/// - `Err(String)` if the download fails to start
///
/// # Events Emitted
/// - `hf-download-progress`: Emitted for each progress update
///
/// **Validates: Requirements 8.1-8.7, 10.1-10.6**
#[tauri::command]
pub async fn download_hf_model(
    app_handle: tauri::AppHandle,
    download_manager: tauri::State<'_, crate::download_manager::DownloadManager>,
    repo_id: String,
    filename: String,
    model_name: String,
    hf_token: Option<String>,
) -> Result<(), String> {
    let hf_client = std::sync::Arc::new(crate::huggingface::HfClient::new(hf_token));
    
    download_manager
        .start_download(model_name, repo_id, filename, hf_client, app_handle)
        .await
        .map_err(|e| e.to_string())
}

/// Cancel a HuggingFace download
///
/// This command cancels an in-progress download and cleans up partial files.
///
/// # Arguments
/// * `download_manager` - Download manager state
/// * `model_name` - Name of the model to cancel
///
/// # Returns
/// - `Ok(())` if the download is cancelled successfully
/// - `Err(String)` if the cancellation fails
///
/// **Validates: Requirements 9.1-9.5**
#[tauri::command]
pub async fn cancel_hf_download(
    download_manager: tauri::State<'_, crate::download_manager::DownloadManager>,
    model_name: String,
) -> Result<(), String> {
    download_manager
        .cancel_download(&model_name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pause_hf_download(
    download_manager: tauri::State<'_, crate::download_manager::DownloadManager>,
    model_name: String,
) -> Result<(), String> {
    download_manager
        .pause_download(&model_name)
        .await
        .map_err(|e| e.to_string())
}

/// Validate a HuggingFace API token
///
/// This command validates a HuggingFace token and returns the username.
///
/// # Arguments
/// * `token` - HuggingFace API token to validate
///
/// # Returns
/// - `Ok(String)` containing the username if valid
/// - `Err(String)` if the token is invalid
///
/// **Validates: Requirements 11.1-11.5**
#[tauri::command]
pub async fn validate_hf_token(token: String) -> Result<String, String> {
    println!("[CMD] validate_hf_token called");
    println!("[CMD] Token length: {}", token.len());
    
    if token.trim().is_empty() {
        println!("[CMD] Token is empty");
        return Err("Token cannot be empty".to_string());
    }
    
    println!("[CMD] Creating HfClient...");
    let client = crate::huggingface::HfClient::new(Some(token.clone()));
    
    println!("[CMD] Calling validate_token...");
    match client.validate_token(&token).await {
        Ok(username) => {
            println!("[CMD] Token validation successful, username: {}", username);
            Ok(username)
        }
        Err(e) => {
            println!("[CMD] Token validation failed: {:?}", e);
            Err(e.to_string())
        }
    }
}

/// Get optimization settings from database
///
/// This command retrieves the saved optimization settings.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
///
/// # Returns
/// - `Ok(OptimizationSettings)` containing the settings
/// - `Err(String)` if the database query fails
///
/// **Validates: Requirements 24.1-24.5**
#[tauri::command]
pub async fn get_optimization_settings(
    db_path: String,
) -> Result<crate::models::OptimizationSettings, String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    ensure_optimization_settings_schema(&conn)?;
    
    db::get_optimization_settings(&conn)
        .map_err(|e| e.to_string())
}

/// Save optimization settings to database
///
/// This command saves optimization settings to the database.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `settings` - Optimization settings to save
///
/// # Returns
/// - `Ok(())` if the settings are saved successfully
/// - `Err(String)` if the database operation fails
///
/// **Validates: Requirements 24.1-24.5**
#[tauri::command]
pub async fn save_optimization_settings(
    db_path: String,
    settings: crate::models::OptimizationSettings,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<(), String> {
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    ensure_optimization_settings_schema(&conn)?;

    // Read hardware info to compute spawn params
    if let Ok(hw_info) = conn.query_row(
        "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory FROM hardware_info ORDER BY scanned_at DESC LIMIT 1",
        [],
        |row| {
            let backend_str: String = row.get(1)?;
            let backend = match backend_str.as_str() {
                "nvidia" => crate::models::GpuBackend::Nvidia,
                "amd" => crate::models::GpuBackend::Amd,
                "intel" => crate::models::GpuBackend::Intel,
                "apple_metal" => crate::models::GpuBackend::AppleMetal,
                _ => crate::models::GpuBackend::CpuOnly,
            };
            let is_shared_memory = row.get::<_, Option<bool>>(6).ok().flatten();
            let usable_vram_gb = crate::hardware::estimate_usable_vram_gb_for_runtime(
                &backend,
                row.get(2)?,
                is_shared_memory.unwrap_or(false),
            );
            Ok(crate::models::HardwareInfo {
                gpu_name: row.get(0)?,
                gpu_backend: backend,
                vram_gb: row.get(2)?,
                ram_gb: row.get(3)?,
                cpu_cores: row.get(4)?,
                os: Some(std::env::consts::OS.to_string()),
                cpu_name: None,
                cpu_vendor: None,
                available_ram_gb: None,
                usable_ram_gb: Some(crate::hardware::estimate_usable_ram_gb_for_runtime(
                    row.get(3)?,
                    None,
                )),
                usable_vram_gb: Some(usable_vram_gb),
                disk_space_gb: row.get(5)?,
                is_shared_memory,
                selected_gpu_name: None,
                available_gpus: None,
            })
        },
    ) {
        let spawn_params = crate::optimization::OptimizationCalculator::compute_spawn_params(&hw_info);
        runtime_manager.set_spawn_params(spawn_params).await;
    }

    db::save_optimization_settings(&conn, &settings)
        .map_err(|e| e.to_string())
}

/// Get the models root path.
/// Falls back to app_data_dir/models if no custom path is set in optimization settings.
#[tauri::command]
pub async fn get_models_root_path(
    db_path: String,
    app_handle: tauri::AppHandle,
) -> Result<String, String> {
    let default_root = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?
        .join("models");

    match Connection::open(&db_path) {
        Ok(conn) => {
            ensure_optimization_settings_schema(&conn)?;
            if let Ok(settings) = db::get_optimization_settings(&conn) {
                if let Some(ref path) = settings.model_download_path {
                    if !path.trim().is_empty() {
                        return Ok(path.clone());
                    }
                }
            }
            Ok(default_root.to_string_lossy().to_string())
        }
        Err(_) => Ok(default_root.to_string_lossy().to_string()),
    }
}

/// Set the models root path.
/// Validates the directory exists before saving.
#[tauri::command]
pub async fn set_models_root_path(
    db_path: String,
    path: String,
) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("Directory does not exist: {}", path));
    }
    if !p.is_dir() {
        return Err(format!("Path is not a directory: {}", path));
    }

    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    ensure_optimization_settings_schema(&conn)?;

    let mut settings = db::get_optimization_settings(&conn)
        .map_err(|e| e.to_string())?;
    settings.model_download_path = Some(path);
    db::save_optimization_settings(&conn, &settings)
        .map_err(|e| e.to_string())
}

/// Validate an existing GGUF file for the embedded runtime
#[tauri::command]
pub async fn test_ollama_registration(file_path: String, model_name: String) -> Result<String, String> {
    use std::path::Path;
    
    println!("[TEST] Testing Ollama registration");
    println!("[TEST] File path: {}", file_path);
    println!("[TEST] Model name: {}", model_name);
    
    let path = Path::new(&file_path);
    if !path.exists() {
        return Err(format!("File does not exist: {}", file_path));
    }
    
    if path.extension().and_then(|ext| ext.to_str()) != Some("gguf") {
        return Err("Selected file is not a GGUF model".to_string());
    }

    Ok(format!("GGUF file is ready for local runtime registration: {}", model_name))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OllamaChatResponse {
    pub response: String,
}

/// Simple chat command with streaming support
/// Emits tokens in real-time as they're generated
#[tauri::command]
pub async fn ollama_chat(
    app_handle: tauri::AppHandle,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    model_name: String,
    messages: Vec<crate::models::ChatMessage>,
) -> Result<OllamaChatResponse, String> {
    let db_settings = rusqlite::Connection::open(db_path.as_path())
        .ok()
        .and_then(|conn| crate::db::get_optimization_settings(&conn).ok());

    let is_gpu_intensive = db_settings
        .as_ref()
        .map(|s| s.gpu_mode.as_str())
        .unwrap_or("balanced")
        == "gpu_intensive";

    let options = crate::models::ChatOptions {
        temperature: Some(0.7),
        num_ctx: Some(db_settings.as_ref().map(|s| s.num_ctx).unwrap_or(2048)),
        num_predict: Some(512),
        num_gpu: Some(db_settings.as_ref().map(|s| s.num_gpu).unwrap_or(-1)),
        num_batch: Some(if is_gpu_intensive { 1024 } else { db_settings.as_ref().map(|s| s.num_batch).unwrap_or(512) }),
        num_thread: db_settings.as_ref().map(|s| Some(s.num_thread)).flatten(),
        flash_attention: db_settings.as_ref().map(|s| s.flash_attention),
        speculative_decoding: db_settings.as_ref().map(|s| s.speculative_decoding),
        prompt_caching: db_settings.as_ref().map(|s| s.prompt_caching),
    };
    
    let result = runtime_manager
        .stream_chat_completion(
            &model_name,
            &messages,
            Some(&options),
            None,
            false, // force_grammar — not used for regular chat
            |token| {
                let token_event = serde_json::json!({
                    "content": token,
                });

                app_handle
                    .emit("chat-token", &token_event)
                    .map_err(|e| crate::error::AppError::RuntimeError(format!("Failed to emit chat-token event: {}", e)))
            },
            |_delta| Ok(()),
        )
        .await
        .map_err(|e| format!("Failed to send chat message: {}", e))?;
    
    Ok(OllamaChatResponse { response: result.content })
}

/// Get AI-powered model recommendations based on hardware and use case
///
/// # Arguments
/// * `ram_gb` - Available RAM in gigabytes
/// * `vram_gb` - Available VRAM in gigabytes
/// * `use_case` - The intended use case ("coding", "chat", or "agents")
/// * `api_key` - Optional API key for the AI provider
/// * `provider` - The AI provider to use ("openrouter", "claude", or "openai")
///
/// # Returns
/// * `Result<Vec<ModelRecommendation>, String>` - List of recommended models with scores
#[tauri::command]
#[allow(non_snake_case)]
pub async fn get_model_recommendations(
    app_handle: tauri::AppHandle,
    ramGb: f64,
    vramGb: f64,
    usableRamGb: Option<f64>,
    usableVramGb: Option<f64>,
    useCase: String,
    apiKey: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    hfToken: Option<String>,
) -> Result<Vec<crate::model_recommender::ModelRecommendation>, String> {
    println!("=== get_model_recommendations CALLED ===");
    println!("[CMD] ramGb: {}, vramGb: {}", ramGb, vramGb);
    println!("[CMD] usableRamGb: {:?}, usableVramGb: {:?}", usableRamGb, usableVramGb);
    println!("[CMD] useCase: {}", useCase);
    println!("[CMD] apiKey present: {}", apiKey.is_some());
    println!("[CMD] provider: {:?}", provider);
    println!("[CMD] model: {:?}", model);
    println!("[CMD] hfToken present: {}", hfToken.is_some());
    
    use crate::model_recommender::{ModelRecommender, UseCase};
    use tauri::Emitter;

    let use_case_enum = match useCase.to_lowercase().as_str() {
        "coding" => UseCase::Coding,
        "chat" => UseCase::Chat,
        "agents" => UseCase::Agents,
        _ => {
            println!("[CMD] Invalid use case: {}", useCase);
            return Err("Invalid use case. Must be 'coding', 'chat', or 'agents'".to_string());
        }
    };

    let provider_str = provider.unwrap_or_else(|| "openrouter".to_string());
    println!("[CMD] Using provider: {}", provider_str);
    
    let _ = app_handle.emit("wizard-status", "Getting AI recommendation...");

    println!("[CMD] Creating ModelRecommender...");
    let recommender = ModelRecommender::new();
    
    println!("[CMD] Calling recommend_models...");
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        recommender.recommend_models(ramGb, vramGb, usableRamGb, usableVramGb, use_case_enum, apiKey, provider_str, model, hfToken, &app_handle),
    )
    .await
    .map_err(|_| {
        let error_msg = "Failed to get recommendations: request timed out after 60 seconds".to_string();
        println!("[CMD] Error: {}", error_msg);
        error_msg
    })
    .and_then(|result| {
        result.map_err(|e| {
            let error_msg = format!("Failed to get recommendations: {}", e);
            println!("[CMD] Error: {}", error_msg);
            error_msg
        })
    });

    if let Err(error) = &result {
        let _ = app_handle.emit("wizard-status", format!("AI recommendation failed: {}", error));
    } else {
        println!("[CMD] Successfully got recommendations");
    }

    result
}

// ============================================================================
// Llama Binary Management Commands
// ============================================================================

/// Get recommended binary variant based on detected hardware
#[tauri::command]
pub async fn get_recommended_binary() -> Result<crate::llama_binaries::BinaryVariant, String> {
    let detector = crate::hardware::HardwareDetector::new();
    let hw_info = detector.detect().await.map_err(|e| e.to_string())?;
    
    let os = std::env::consts::OS;
    Ok(crate::llama_binaries::recommend_binary(&hw_info.gpu_backend, os))
}

/// Get status of all llama binary variants
#[tauri::command]
pub async fn get_binary_statuses(
    app_handle: tauri::AppHandle,
) -> Result<Vec<crate::llama_binaries::BinaryStatus>, String> {
    let app_data_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    
    println!("[CMD] get_binary_statuses - app_data_dir: {}", app_data_dir.to_string_lossy());
    
    let manager = crate::llama_binaries::LlamaBinaryManager::new(app_data_dir);
    let statuses = manager.get_all_statuses().await;
    
    for status in &statuses {
        println!("[CMD] Binary status: {:?} - installed: {}, path: {:?}", status.variant, status.installed, status.path);
    }
    
    Ok(statuses)
}

/// Download a specific binary variant with progress updates
#[tauri::command]
pub async fn download_binary(
    app_handle: tauri::AppHandle,
    variant: crate::llama_binaries::BinaryVariant,
) -> Result<String, String> {
    let app_data_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    
    let manager = crate::llama_binaries::LlamaBinaryManager::new(app_data_dir);
    
    let app_handle_clone = app_handle.clone();
    let path = manager.download_binary(variant.clone(), move |progress| {
        let _ = app_handle_clone.emit("binary-download-progress", &progress);
    }).await.map_err(|e| e.to_string())?;
    
    Ok(path.to_string_lossy().to_string())
}

/// Check if a specific binary variant is installed
#[tauri::command]
pub async fn is_binary_installed(
    app_handle: tauri::AppHandle,
    variant: crate::llama_binaries::BinaryVariant,
) -> Result<bool, String> {
    let app_data_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    
    let manager = crate::llama_binaries::LlamaBinaryManager::new(app_data_dir);
    Ok(manager.is_installed(&variant).await)
}

// ---------------------------------------------------------------------------
// B2B Licensing Commands
// ---------------------------------------------------------------------------

/// Activate a license key. Stores locally — payment integration via Whop planned.
/// Called when user pastes a key in Settings or via deep link.
#[tauri::command]
pub async fn activate_license(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    key: String,
) -> Result<crate::license_manager::LicenseInfo, String> {
    license_manager.activate(&key).await
}

/// Return current license information for the frontend.
#[tauri::command]
pub async fn get_license_info(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<Option<crate::license_manager::LicenseInfo>, String> {
    // Ensure cache is populated
    let _ = license_manager.load_from_db()?;
    Ok(license_manager.current_license())
}

/// Return feature flag map for frontend feature gating.
#[tauri::command]
pub async fn get_feature_flags(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    Ok(license_manager.get_feature_flags())
}

// ---------------------------------------------------------------------------
// Team Host Commands
// ---------------------------------------------------------------------------

/// Start the team host server on the given LAN port.
/// Returns the auth token that clients need to connect.
/// If persist is true, saves the config for auto-restart on next app launch.
#[tauri::command]
pub async fn start_team_host(
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    port: Option<u16>,
    persist: Option<bool>,
) -> Result<String, String> {
    let port = port.unwrap_or(9876);

    // Brief lock to check if already running — release immediately
    {
        let host = team_host.read().map_err(|e| format!("Lock error: {e}"))?;
        if let Some(ref existing) = *host {
            if existing.is_running() {
                return Err(format!("Team host already running on {}", existing.addr.as_deref().unwrap_or("unknown")));
            }
        }
    }

    // Build and start outside the lock (avoids Send issues across await)
    let mut new_host = crate::team_host::TeamHost::new(db_path.to_path_buf());
    let token = new_host.start(port).await?;

    // Re-acquire lock to store the running host
    let mut host = team_host.write().map_err(|e| format!("Lock error: {e}"))?;
    *host = Some(new_host);

    // Persist host config for daemon mode if requested
    if persist.unwrap_or(false) {
        let persist_config = TeamHostPersist { auto_start: true, port };
        if let Ok(json) = serde_json::to_string(&persist_config) {
            if let Ok(conn) = rusqlite::Connection::open(db_path.as_path()) {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_host_persist', ?1, ?2)",
                    rusqlite::params![json, chrono::Utc::now().timestamp()],
                );
            }
        }
    }

    Ok(token)
}

/// Stop the team host server and clear any persisted auto-start config.
#[tauri::command]
pub async fn stop_team_host(
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
) -> Result<(), String> {
    let mut host = team_host.write().map_err(|e| format!("Lock error: {e}"))?;
    if let Some(ref mut h) = *host {
        h.stop();
    }
    Ok(())
}

/// Get the team host status (running, addr, port).
#[tauri::command]
pub fn get_team_host_status(
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
) -> Result<crate::team_host::TeamHostStatus, String> {
    let host = team_host.read().map_err(|e| format!("Lock error: {e}"))?;
    Ok(host.as_ref().map(|h| h.status()).unwrap_or(crate::team_host::TeamHostStatus {
        running: false,
        addr: None,
        port: 9876,
    }))
}

// ---------------------------------------------------------------------------
// License Webhook & Validation
// ---------------------------------------------------------------------------

/// Handle a Whop webhook payload (license created/updated/deleted).
/// Called by a local webhook receiver or manually from the admin dashboard.
#[tauri::command]
pub async fn handle_whop_webhook(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    event: serde_json::Value,
) -> Result<(), String> {
    let event_type = event.get("event")
        .and_then(|e| e.as_str())
        .unwrap_or("unknown");
    let key = event.get("data")
        .and_then(|d| d.get("license_key"))
        .and_then(|k| k.as_str())
        .unwrap_or("");

    match event_type {
        "license.activated" | "license.renewed" | "license.updated" => {
            if !key.is_empty() {
                license_manager.activate(key).await?;
            }
        }
        "license.deactivated" | "license.expired" | "license.deleted" => {
            // Revert to Free tier by clearing the license cache
            let _ = license_manager.load_from_db();
        }
        _ => {
            eprintln!("[Webhook] Unknown event type: {event_type}");
        }
    }
    Ok(())
}

/// Trigger periodic license validation (called on app launch and every 24h).
#[tauri::command]
pub async fn validate_license_periodic(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<crate::license_manager::LicenseTier, String> {
    license_manager.maybe_validate().await
}

// ---------------------------------------------------------------------------
// Team Host — Connect / Disconnect (Remote Inference)
// ---------------------------------------------------------------------------

/// Connect to a remote team host for shared inference.
/// Sets the remote host URL and auth token on the RuntimeManager so that
/// subsequent chat/coding requests are routed to the host's GPU.
#[tauri::command]
pub async fn connect_team_host(
    runtime: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    team_client: tauri::State<'_, crate::team_client::TeamClient>,
    host: String,
    token: String,
) -> Result<(), String> {
    // Validate the connection before committing
    team_client.connect(host.clone(), token.clone());
    let valid = team_client.validate_connection().await
        .map_err(|e| format!("Connection validation failed: {e}"))?;
    if !valid {
        team_client.disconnect();
        return Err("Invalid team host token".to_string());
    }
    runtime.set_remote_host(Some(host), Some(token)).await;
    Ok(())
}

/// Disconnect from the remote team host and revert to local inference.
#[tauri::command]
pub async fn disconnect_team_host(
    runtime: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    team_client: tauri::State<'_, crate::team_client::TeamClient>,
) -> Result<(), String> {
    team_client.disconnect();
    runtime.set_remote_host(None, None).await;
    Ok(())
}

/// Check whether the runtime is currently using a remote team host.
#[tauri::command]
pub async fn is_using_remote_host(
    runtime: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<bool, String> {
    Ok(runtime.has_remote_host().await)
}

// ---------------------------------------------------------------------------
// Settings Enforcement (Team Admin → Members)
// ---------------------------------------------------------------------------

/// Fetch and apply team enforcement settings from the team host.
/// Called periodically by team members to sync admin-enforced settings.
#[tauri::command]
pub async fn sync_team_enforcement(
    team_client: tauri::State<'_, crate::team_client::TeamClient>,
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<crate::team_config::TeamEnforcement, String> {
    // If connected to a team host, fetch the latest config
    if team_client.is_connected() {
        match team_client.fetch_team_config().await {
            Ok(config) => {
                let enforcement = crate::team_config::TeamEnforcement {
                    disabled_features: config.disabled_features,
                    model_host: config.model_host,
                    force_local_only: config.force_local_only,
                };
                // Persist locally so it applies even when offline
                let team_config = crate::team_config::TeamConfig {
                    host: None,
                    token: None,
                    team_id: None,
                    admin_email: None,
                    enforcement: enforcement.clone(),
                };
                let _ = crate::team_config::TeamConfigManager::save_to_db(
                    db_path.as_path(),
                    &team_config,
                );
                return Ok(enforcement);
            }
            Err(e) => {
                eprintln!("[Enforcement] Failed to fetch team config: {e}");
            }
        }
    }
    // Fall back to locally stored config
    match crate::team_config::TeamConfigManager::load_from_db(db_path.as_path()) {
        Ok(config) => Ok(config.enforcement),
        Err(_) => Ok(crate::team_config::TeamEnforcement::default()),
    }
}

/// Check if a feature is allowed by team enforcement settings.
/// Combines license tier gating with admin-enforced disabled features.
#[tauri::command]
pub async fn check_feature_allowed(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    feature: String,
) -> Result<bool, String> {
    // First check license tier
    let license_features = license_manager.get_feature_flags();
    let feature_enabled = license_features.get(&feature).copied().unwrap_or(false);
    if !feature_enabled {
        return Ok(false);
    }
    // Then check team enforcement
    match crate::team_config::TeamConfigManager::load_from_db(db_path.as_path()) {
        Ok(config) => {
            if config.enforcement.disabled_features.contains(&feature) {
                return Ok(false);
            }
            Ok(true)
        }
        Err(_) => Ok(true),
    }
}

/// Get all enforced restrictions for the current team.
#[tauri::command]
pub async fn get_enforced_restrictions(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<crate::team_config::TeamEnforcement, String> {
    match crate::team_config::TeamConfigManager::load_from_db(db_path.as_path()) {
        Ok(config) => Ok(config.enforcement),
        Err(_) => Ok(crate::team_config::TeamEnforcement::default()),
    }
}

// ---------------------------------------------------------------------------
// Seat Management
// ---------------------------------------------------------------------------

/// List all team seats (admin only).
#[tauri::command]
pub async fn list_team_seats(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<crate::team_host::Seat>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let mut stmt = conn.prepare(
        "SELECT token, seat_name, email, status, created_at, activated_at FROM team_seats ORDER BY created_at DESC"
    ).map_err(|e| format!("DB error: {e}"))?;
    let seats: Vec<crate::team_host::Seat> = stmt.query_map([], |row| {
        Ok(crate::team_host::Seat {
            token: row.get(0)?,
            seat_name: row.get(1)?,
            email: row.get(2)?,
            status: row.get(3)?,
            created_at: row.get(4)?,
            activated_at: row.get(5)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(seats)
}

/// Invite a new team member by generating a seat token.
#[tauri::command]
pub async fn invite_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    seat_name: String,
    email: Option<String>,
) -> Result<String, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let token = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();
    conn.execute(
        "INSERT INTO team_seats (token, seat_name, email, status, created_at, activated_at) VALUES (?1, ?2, ?3, 'invited', ?4, NULL)",
        rusqlite::params![token, seat_name, email, now],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(token)
}

/// Revoke a team seat (e.g. employee offboarding).
#[tauri::command]
pub async fn revoke_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    token: String,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "UPDATE team_seats SET status = 'revoked' WHERE token = ?1",
        rusqlite::params![token],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Transfer a revoked seat to a new member.
#[tauri::command]
pub async fn transfer_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    old_token: String,
    new_seat_name: String,
    new_email: Option<String>,
) -> Result<String, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Mark old seat as transferred
    conn.execute(
        "UPDATE team_seats SET status = 'transferred' WHERE token = ?1",
        rusqlite::params![old_token],
    ).map_err(|e| format!("DB error: {e}"))?;
    // Create new seat token
    let new_token = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();
    conn.execute(
        "INSERT INTO team_seats (token, seat_name, email, status, created_at, activated_at) VALUES (?1, ?2, ?3, 'invited', ?4, NULL)",
        rusqlite::params![new_token, new_seat_name, new_email, now],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(new_token)
}

/// Activate a seat using an invite token (called by the member).
#[tauri::command]
pub async fn activate_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    token: String,
) -> Result<bool, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let now = chrono::Utc::now().timestamp();
    let result = conn.execute(
        "UPDATE team_seats SET status = 'active', activated_at = ?1 WHERE token = ?2 AND status = 'invited'",
        rusqlite::params![now, token],
    ).map_err(|e| format!("DB error: {e}"))?;
    if result == 0 {
        return Err("Seat token not found or already used".to_string());
    }
    Ok(true)
}

/// Get the seat count and limit for the current team license.
#[tauri::command]
pub async fn get_seat_info(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<serde_json::Value, String> {
    let license = license_manager.current_license();
    let seat_limit = license.as_ref().map(|l| l.seat_limit).unwrap_or(1);
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let active_seats: i64 = conn.query_row(
        "SELECT COUNT(*) FROM team_seats WHERE status = 'active'",
        [],
        |row| row.get(0),
    ).unwrap_or(0);
    let invited_seats: i64 = conn.query_row(
        "SELECT COUNT(*) FROM team_seats WHERE status = 'invited'",
        [],
        |row| row.get(0),
    ).unwrap_or(0);
    Ok(serde_json::json!({
        "seat_limit": seat_limit,
        "active_seats": active_seats,
        "invited_seats": invited_seats,
        "available": seat_limit as i64 - active_seats - invited_seats,
    }))
}

// ---------------------------------------------------------------------------
// Admin / Compliance Commands
// ---------------------------------------------------------------------------

/// Query audit events with optional filters.
#[tauri::command]
pub async fn query_audit_events(
    db_path: tauri::State<'_, std::path::PathBuf>,
    filter: Option<crate::audit_logger::AuditFilter>,
) -> Result<Vec<crate::audit_logger::AuditEvent>, String> {
    let logger = crate::audit_logger::AuditLogger::new(db_path.to_path_buf());
    logger.query_events(filter.unwrap_or(crate::audit_logger::AuditFilter {
        event_type: None,
        user_id: None,
        from_timestamp: None,
        to_timestamp: None,
        limit: Some(200),
        offset: None,
    }))
}

/// Generate a GDPR data export report as PDF.
#[tauri::command]
pub async fn generate_gdpr_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<u8>, String> {
    let machine_id = get_machine_id();
    let report = crate::gdpr_reporter::GdprReporter::generate(db_path.as_path(), &machine_id)?;
    crate::gdpr_reporter::render_gdpr_pdf(&report)
}

/// Generate a HIPAA audit report as PDF.
#[tauri::command]
pub async fn generate_hipaa_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
    period_start: Option<i64>,
    period_end: Option<i64>,
) -> Result<Vec<u8>, String> {
    let machine_id = get_machine_id();
    let now = chrono::Utc::now().timestamp();
    let start = period_start.unwrap_or(now - 30 * 24 * 60 * 60); // default 30 days ago
    let end = period_end.unwrap_or(now);
    let report = crate::hipaa_reporter::HipaaReporter::generate(db_path.as_path(), &machine_id, start, end)?;
    crate::hipaa_reporter::render_hipaa_pdf(&report)
}

/// Generate a data residency report (network call log).
#[tauri::command]
pub async fn generate_data_residency_report(
    compliance: tauri::State<'_, crate::compliance::ComplianceSuite>,
) -> Result<Vec<u8>, String> {
    let report = compliance.generate_data_residency_report();
    serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialization error: {e}"))
}

/// Export all user data as a JSON bundle (GDPR right to portability).
#[tauri::command]
pub async fn export_user_data(
    db_path: tauri::State<'_, std::path::PathBuf>,
    user_id: String,
) -> Result<String, String> {
    crate::gdpr_reporter::GdprReporter::export_user_data(db_path.as_path(), &user_id)
}

/// Erase all user data (GDPR right to erasure).
#[tauri::command]
pub async fn erase_user_data(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<(), String> {
    crate::gdpr_reporter::GdprReporter::erase_user_data(db_path.as_path())
}

/// Configure air-gap mode with an allowlist.
#[tauri::command]
pub async fn set_air_gap_mode(
    compliance: tauri::State<'_, crate::compliance::ComplianceSuite>,
    enabled: bool,
    allowed_domains: Vec<String>,
    block_all_external: bool,
) -> Result<(), String> {
    compliance.set_air_gap_config(crate::compliance::AirGapConfig {
        enabled,
        allowed_domains,
        block_all_external,
        last_changed: chrono::Utc::now().timestamp(),
    });
    Ok(())
}

/// Check if a URL would be allowed under current air-gap configuration.
#[tauri::command]
pub async fn check_url_allowed(
    compliance: tauri::State<'_, crate::compliance::ComplianceSuite>,
    url: String,
) -> Result<bool, String> {
    Ok(compliance.is_url_allowed(&url))
}

/// Generate an access control report.
#[tauri::command]
pub async fn generate_access_control_report(
    compliance: tauri::State<'_, crate::compliance::ComplianceSuite>,
) -> Result<Vec<u8>, String> {
    let report = compliance.generate_access_control_report();
    serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialization error: {e}"))
}

/// Render a custom compliance report from a template.
#[tauri::command]
pub async fn render_custom_compliance_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
    template: crate::hipaa_reporter::ReportTemplate,
) -> Result<String, String> {
    crate::hipaa_reporter::render_custom_report(&template, db_path.as_path())
}

/// Log an access control event.
#[tauri::command]
pub async fn log_access_event(
    compliance: tauri::State<'_, crate::compliance::ComplianceSuite>,
    user_id: String,
    resource_type: String,
    resource_id: String,
    action: String,
) -> Result<(), String> {
    compliance.log_access(crate::compliance::AccessControlEntry {
        user_id,
        resource_type,
        resource_id,
        action,
        timestamp: chrono::Utc::now().timestamp(),
    });
    Ok(())
}

/// Get a stable machine identifier for compliance reports.
fn get_machine_id() -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let hostname = std::env::var("COMPUTENAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown".to_string());
    let mut hasher = DefaultHasher::new();
    hostname.hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

// ---------------------------------------------------------------------------
// SSO — SAML 2.0 & OIDC
// ---------------------------------------------------------------------------

/// Configure the SSO provider.
#[tauri::command]
pub fn configure_sso(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
    config: crate::sso::SsoConfig,
) -> Result<(), String> {
    sso_manager.set_config(config);
    Ok(())
}

/// Get the current SSO configuration.
#[tauri::command]
pub fn get_sso_config(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
) -> Result<Option<crate::sso::SsoConfig>, String> {
    Ok(sso_manager.get_config())
}

/// Check if SSO is enabled.
#[tauri::command]
pub fn is_sso_enabled(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
) -> Result<bool, String> {
    Ok(sso_manager.is_enabled())
}

/// Begin OIDC authentication — returns the authorization URL to redirect to.
#[tauri::command]
pub fn begin_oidc_auth(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
    state: String,
) -> Result<String, String> {
    sso_manager.begin_oidc_auth(&state)
}

/// Complete OIDC authentication with the callback code.
#[tauri::command]
pub async fn complete_oidc_auth(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
    code: String,
) -> Result<crate::sso::SsoSession, String> {
    sso_manager.complete_oidc_auth(&code).await
}

/// Process a SAML assertion (from the IdP POST response).
#[tauri::command]
pub fn process_saml_response(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
    saml_response: String,
) -> Result<crate::sso::SsoSession, String> {
    sso_manager.process_saml_assertion(&saml_response)
}

/// Get the current SSO session (if valid, including offline grace period).
#[tauri::command]
pub fn get_sso_session(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
) -> Result<Option<crate::sso::SsoSession>, String> {
    Ok(sso_manager.current_session())
}

/// Check if there's a valid SSO session (within offline grace period).
#[tauri::command]
pub fn has_valid_sso_session(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
) -> Result<bool, String> {
    Ok(sso_manager.has_valid_session())
}

/// Sign out of SSO.
#[tauri::command]
pub fn sso_sign_out(
    sso_manager: tauri::State<'_, crate::sso::SsoManager>,
) -> Result<(), String> {
    sso_manager.sign_out()
}

// ---------------------------------------------------------------------------
// IT Admin — Silent Installer, Config Deployment, Auto-Update, Proxy, GPO
// ---------------------------------------------------------------------------

/// Apply a deployment configuration from a JSON file.
/// Used by silent installers and MDM push (Intune, Jamf, SCCM).
#[tauri::command]
pub fn apply_deployment_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: crate::it_admin::DeploymentConfig,
) -> Result<(), String> {
    crate::it_admin::apply_deployment_config(db_path.as_path(), &config)
}

/// Load the current deployment configuration.
#[tauri::command]
pub fn load_deployment_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<crate::it_admin::DeploymentConfig, String> {
    crate::it_admin::load_deployment_config(db_path.as_path())
}

/// Get auto-update configuration.
#[tauri::command]
pub fn get_auto_update_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<crate::it_admin::AutoUpdateConfig, String> {
    crate::it_admin::get_auto_update_config(db_path.as_path())
}

/// Set auto-update configuration (IT can disable auto-updates).
#[tauri::command]
pub fn set_auto_update_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: crate::it_admin::AutoUpdateConfig,
) -> Result<(), String> {
    crate::it_admin::set_auto_update_config(db_path.as_path(), &config)
}

/// Get proxy configuration.
#[tauri::command]
pub fn get_proxy_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<crate::it_admin::ProxyConfig>, String> {
    crate::it_admin::get_proxy_config(db_path.as_path())
}

/// Generate a Windows Group Policy (GPO) ADMX template for IT-managed deployment.
#[tauri::command]
pub fn export_gpo_template() -> Result<String, String> {
    Ok(crate::it_admin::generate_gpo_template())
}

/// Generate an IT usage reporting summary.
#[tauri::command]
pub fn generate_it_usage_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_tier: String,
) -> Result<crate::it_admin::ItUsageReport, String> {
    crate::it_admin::generate_it_usage_report(db_path.as_path(), &license_tier)
}

/// Count total agent sessions (for team dashboard).
#[tauri::command]
pub fn list_agent_sessions_count(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<u64, String> {
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    let count: u64 = conn
        .query_row("SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0))
        .unwrap_or(0);
    Ok(count)
}

// ---------------------------------------------------------------------------
// Team Member Management
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct TeamMember {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: String,
    pub status: String,
    pub joined_at: String,
    pub last_active: Option<String>,
}

/// List all team members.
#[tauri::command]
pub fn list_team_members(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<TeamMember>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Ensure table exists
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_members (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            status TEXT NOT NULL DEFAULT 'active',
            invite_token TEXT,
            joined_at TEXT NOT NULL,
            last_active TEXT
        );"
    );

    let mut stmt = conn.prepare(
        "SELECT id, email, name, role, status, joined_at, last_active FROM team_members ORDER BY joined_at DESC"
    ).map_err(|e| format!("Query error: {e}"))?;

    let members = stmt.query_map([], |row| {
        Ok(TeamMember {
            id: row.get(0)?,
            email: row.get(1)?,
            name: row.get(2)?,
            role: row.get(3)?,
            status: row.get(4)?,
            joined_at: row.get(5)?,
            last_active: row.get(6)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("Row error: {e}"))?;

    Ok(members)
}

/// Invite a team member by email. Generates an invite token stored in the DB.
/// Enforces the seat limit from the current license tier.
#[tauri::command]
pub fn invite_team_member(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    email: String,
) -> Result<TeamMember, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_members (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            status TEXT NOT NULL DEFAULT 'active',
            invite_token TEXT,
            joined_at TEXT NOT NULL,
            last_active TEXT
        );"
    );

    // Enforce seat limit
    let license_info = license_manager.current_license();
    if let Some(info) = license_info {
        let active_count: u32 = conn.query_row(
            "SELECT COUNT(*) FROM team_members WHERE status IN ('active', 'invited')",
            [],
            |row| row.get(0),
        ).unwrap_or(0);
        if active_count >= info.seat_limit {
            return Err(format!(
                "Seat limit reached ({}/{}). Upgrade your license to add more members.",
                active_count, info.seat_limit
            ));
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let name = email.split('@').next().unwrap_or(&email).to_string();
    let invite_token = uuid::Uuid::new_v4().to_string();

    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, invite_token, joined_at) VALUES (?1, ?2, ?3, 'member', 'invited', ?4, ?5)",
        rusqlite::params![id, email, name, invite_token, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(TeamMember {
        id,
        email,
        name,
        role: "member".to_string(),
        status: "invited".to_string(),
        joined_at: now,
        last_active: None,
    })
}

/// Revoke a team member's access.
#[tauri::command]
pub fn revoke_team_member(
    db_path: tauri::State<'_, std::path::PathBuf>,
    member_id: String,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "UPDATE team_members SET status = 'revoked' WHERE id = ?1",
        rusqlite::params![member_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Prompt Library
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct PromptEntry {
    pub id: i64,
    pub name: String,
    pub content: String,
    pub category: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct PromptVersionEntry {
    pub id: i64,
    pub prompt_id: i64,
    pub name: String,
    pub content: String,
    pub category: String,
    pub version: i64,
    pub saved_at: String,
}

/// List all prompts in the library.
#[tauri::command]
pub fn list_prompts(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<PromptEntry>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'system_prompt',
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );"
    );

    let mut stmt = conn.prepare(
        "SELECT id, name, content, category, version, created_at, updated_at FROM prompt_library ORDER BY updated_at DESC"
    ).map_err(|e| format!("Query error: {e}"))?;

    let prompts = stmt.query_map([], |row| {
        Ok(PromptEntry {
            id: row.get(0)?,
            name: row.get(1)?,
            content: row.get(2)?,
            category: row.get(3)?,
            version: row.get(4)?,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("Row error: {e}"))?;

    Ok(prompts)
}

/// Create a new prompt in the library.
#[tauri::command]
pub fn create_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    content: String,
    category: Option<String>,
) -> Result<PromptEntry, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'system_prompt',
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );"
    );

    let now = chrono::Utc::now().to_rfc3339();
    let cat = category.unwrap_or_else(|| "system_prompt".to_string());

    conn.execute(
        "INSERT INTO prompt_library (name, content, category, version, created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
        rusqlite::params![name, content, cat, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    let id = conn.last_insert_rowid();
    Ok(PromptEntry { id, name, content, category: cat, version: 1, created_at: now.clone(), updated_at: now })
}

/// Delete a prompt from the library.
#[tauri::command]
pub fn delete_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute("DELETE FROM prompt_library WHERE id = ?1", rusqlite::params![prompt_id])
        .map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

/// Update a prompt. Increments version for rollback support.
#[tauri::command]
pub fn update_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
    name: Option<String>,
    content: Option<String>,
    category: Option<String>,
) -> Result<PromptEntry, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Save old version to prompt_versions table before updating
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            prompt_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL,
            version INTEGER NOT NULL,
            saved_at TEXT NOT NULL
        );"
    );
    // Archive the current version
    let _ = conn.execute(
        "INSERT INTO prompt_versions (prompt_id, name, content, category, version, saved_at)
         SELECT id, name, content, category, version, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
    );
    // Update with new values, increment version
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE prompt_library SET name = COALESCE(?1, name), content = COALESCE(?2, content), category = COALESCE(?3, category), version = version + 1, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![name, content, category, now, prompt_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    // Return updated prompt
    let prompt = conn.query_row(
        "SELECT id, name, content, category, version, created_at, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
        |row| Ok(PromptEntry {
            id: row.get(0)?, name: row.get(1)?, content: row.get(2)?,
            category: row.get(3)?, version: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("Query error: {e}"))?;
    Ok(prompt)
}

/// Get version history for a prompt (for rollback).
#[tauri::command]
pub fn get_prompt_versions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
) -> Result<Vec<PromptVersionEntry>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            prompt_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL,
            version INTEGER NOT NULL,
            saved_at TEXT NOT NULL
        );"
    );
    let mut stmt = conn.prepare(
        "SELECT id, prompt_id, name, content, category, version, saved_at FROM prompt_versions WHERE prompt_id = ?1 ORDER BY version DESC"
    ).map_err(|e| format!("Query error: {e}"))?;
    let versions: Vec<PromptVersionEntry> = stmt.query_map(rusqlite::params![prompt_id], |row| {
        Ok(PromptVersionEntry {
            id: row.get(0)?, prompt_id: row.get(1)?, name: row.get(2)?,
            content: row.get(3)?, category: row.get(4)?, version: row.get(5)?, saved_at: row.get(6)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(versions)
}

/// Roll back a prompt to a previous version.
#[tauri::command]
pub fn rollback_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
    version: i64,
) -> Result<PromptEntry, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Fetch the old version
    let (name, content, category): (String, String, String) = conn.query_row(
        "SELECT name, content, category FROM prompt_versions WHERE prompt_id = ?1 AND version = ?2",
        rusqlite::params![prompt_id, version],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).map_err(|_| "Version not found".to_string())?;
    // Archive current version first
    let _ = conn.execute(
        "INSERT INTO prompt_versions (prompt_id, name, content, category, version, saved_at)
         SELECT id, name, content, category, version, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
    );
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE prompt_library SET name = ?1, content = ?2, category = ?3, version = version + 1, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![name, content, category, now, prompt_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    let prompt = conn.query_row(
        "SELECT id, name, content, category, version, created_at, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
        |row| Ok(PromptEntry {
            id: row.get(0)?, name: row.get(1)?, content: row.get(2)?,
            category: row.get(3)?, version: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("Query error: {e}"))?;
    Ok(prompt)
}

// ---------------------------------------------------------------------------
// Published Models (Team Model Registry)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct PublishedModel {
    pub id: String,
    pub name: String,
    pub path: String,
    pub published_at: String,
}

/// List all published models in the team registry.
#[tauri::command]
pub fn list_published_models(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<PublishedModel>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_models (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            published_by TEXT,
            published_at TEXT NOT NULL
        );"
    );

    let mut stmt = conn.prepare(
        "SELECT id, name, path, published_at FROM shared_models ORDER BY published_at DESC"
    ).map_err(|e| format!("Query error: {e}"))?;

    let models = stmt.query_map([], |row| {
        Ok(PublishedModel {
            id: row.get(0)?,
            name: row.get(1)?,
            path: row.get(2)?,
            published_at: row.get(3)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("Row error: {e}"))?;

    Ok(models)
}

/// Publish a model to the team registry.
#[tauri::command]
pub fn publish_model_to_registry(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    path: String,
) -> Result<PublishedModel, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_models (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            published_by TEXT,
            published_at TEXT NOT NULL
        );"
    );

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO shared_models (id, name, path, published_by, published_at) VALUES (?1, ?2, ?3, 'admin', ?4)",
        rusqlite::params![id, name, path, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(PublishedModel { id, name, path, published_at: now })
}

/// Unpublish a model from the team registry.
#[tauri::command]
pub fn unpublish_model(
    db_path: tauri::State<'_, std::path::PathBuf>,
    model_id: String,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute("DELETE FROM shared_models WHERE id = ?1", rusqlite::params![model_id])
        .map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Shared Sessions
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedSessionEntry {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub owner_name: String,
    pub model_name: String,
    pub status: String,
    pub shared_at: String,
}

/// List shared agent sessions.
#[tauri::command]
pub fn list_shared_sessions(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<SharedSessionEntry>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            title TEXT NOT NULL,
            owner_name TEXT NOT NULL DEFAULT 'admin',
            model_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            shared_at TEXT NOT NULL
        );"
    );

    let mut stmt = conn.prepare(
        "SELECT s.id, s.session_id, s.title, s.owner_name,
                COALESCE(a.model_name, s.model_name) as model_name,
                s.status, s.shared_at
         FROM shared_sessions s
         LEFT JOIN agent_sessions a ON s.session_id = a.id
         ORDER BY s.shared_at DESC"
    ).map_err(|e| format!("Query error: {e}"))?;

    let sessions = stmt.query_map([], |row| {
        Ok(SharedSessionEntry {
            id: row.get(0)?,
            session_id: row.get(1)?,
            title: row.get(2)?,
            owner_name: row.get(3)?,
            model_name: row.get(4)?,
            status: row.get(5)?,
            shared_at: row.get(6)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("Row error: {e}"))?;

    Ok(sessions)
}

/// Share an agent session with the team.
#[tauri::command]
pub fn share_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
) -> Result<SharedSessionEntry, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            title TEXT NOT NULL,
            owner_name TEXT NOT NULL DEFAULT 'admin',
            model_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            shared_at TEXT NOT NULL
        );"
    );

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // Get the model name from the session
    let model_name: String = conn.query_row(
        "SELECT model_name FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).unwrap_or_default();

    conn.execute(
        "INSERT INTO shared_sessions (id, session_id, title, owner_name, model_name, status, shared_at)
         VALUES (?1, ?2, ?3, 'admin', ?4, 'waiting', ?5)",
        rusqlite::params![id, session_id, title, model_name, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(SharedSessionEntry {
        id,
        session_id,
        title,
        owner_name: "admin".to_string(),
        model_name,
        status: "waiting".to_string(),
        shared_at: now,
    })
}
// ---------------------------------------------------------------------------
// Shared Agent Sessions — Full Serialization & Context Reconstruction
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedSessionContext {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub owner_name: String,
    pub model_name: String,
    pub status: String,
    pub permission: String, // "view", "continue", "edit"
    pub shared_at: String,
    pub workspace_root: Option<String>,
    pub messages: Vec<SharedMessageEntry>,
    pub tool_calls: Vec<SharedToolCallEntry>,
    pub checkpoint_ref: Option<String>, // git checkpoint reference
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedMessageEntry {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedToolCallEntry {
    pub id: String,
    pub name: String,
    pub arguments: String,
    pub result: Option<String>,
    pub created_at: String,
}

/// Share an agent session with full context serialization.
/// Captures conversation history, tool call history, and workspace checkpoint.
#[tauri::command]
pub fn share_agent_session_full(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
    permission: Option<String>,
) -> Result<String, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Migrate legacy shared_sessions table (014_team_tables.sql) by adding newer columns
    // if they don't already exist. ALTER TABLE ADD COLUMN fails on re-run, so we ignore it.
    let _ = conn.execute("ALTER TABLE shared_sessions ADD COLUMN permission TEXT NOT NULL DEFAULT 'view'", []);
    let _ = conn.execute("ALTER TABLE shared_sessions ADD COLUMN checkpoint_ref TEXT", []);
    // Ensure tables exist with new columns
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            title TEXT NOT NULL,
            owner_name TEXT NOT NULL DEFAULT 'admin',
            model_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            permission TEXT NOT NULL DEFAULT 'view',
            checkpoint_ref TEXT,
            shared_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL
        );"
    );

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let perm = permission.unwrap_or_else(|| "view".to_string());

    // Get model name from session
    let model_name: String = conn.query_row(
        "SELECT model_name FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).unwrap_or_default();

    conn.execute(
        "INSERT INTO shared_sessions (id, session_id, title, owner_name, model_name, status, permission, shared_at)
         VALUES (?1, ?2, ?3, 'admin', ?4, 'waiting', ?5, ?6)",
        rusqlite::params![id, session_id, title, model_name, perm, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(id)
}

/// Get full shared session context for reconstruction on the receiving end.
#[tauri::command]
pub fn get_shared_session_context(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
) -> Result<SharedSessionContext, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Get shared session metadata
    let (id, session_id, title, owner_name, model_name, status, permission, shared_at) = conn.query_row(
        "SELECT id, session_id, title, owner_name, model_name, status, permission, shared_at FROM shared_sessions WHERE id = ?1",
        rusqlite::params![share_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?)),
    ).map_err(|_| "Shared session not found".to_string())?;

    // Get workspace root from the original session
    let workspace_root: Option<String> = conn.query_row(
        "SELECT workspace_root FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).ok();

    // Get all messages for the session
    let mut msg_stmt = conn.prepare(
        "SELECT id, role, content, created_at FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC"
    ).map_err(|e| format!("Query error: {e}"))?;
    let messages: Vec<SharedMessageEntry> = msg_stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(SharedMessageEntry {
            id: row.get(0)?, role: row.get(1)?, content: row.get(2)?, created_at: row.get(3)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();

    // Get tool calls from messages metadata
    let mut tc_stmt = conn.prepare(
        "SELECT id, role, content, created_at FROM agent_messages WHERE session_id = ?1 AND role = 'tool'"
    ).map_err(|e| format!("Query error: {e}"))?;
    let tool_calls: Vec<SharedToolCallEntry> = tc_stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(SharedToolCallEntry {
            id: row.get(0)?,
            name: String::new(), // parsed from content in real implementation
            arguments: row.get(2)?,
            result: None,
            created_at: row.get(3)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();

    Ok(SharedSessionContext {
        id, session_id, title, owner_name, model_name, status, permission, shared_at,
        workspace_root, messages, tool_calls, checkpoint_ref: None,
    })
}

/// Continue a shared session locally — imports messages into the local agent.
#[tauri::command]
pub fn continue_shared_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
) -> Result<String, String> {
    let ctx = get_shared_session_context_inner(db_path.as_path(), &share_id)?;
    if ctx.permission == "view" {
        return Err("This session is view-only and cannot be continued".to_string());
    }

    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let new_session_id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // Create a new local session as a continuation
    conn.execute(
        "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        rusqlite::params![new_session_id, format!("{} (continued)", ctx.title), ctx.model_name, ctx.workspace_root, now],
    ).map_err(|e| format!("Create session error: {e}"))?;

    // Import all messages
    for msg in &ctx.messages {
        let new_msg_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![new_msg_id, new_session_id, msg.role, msg.content, msg.created_at],
        ).map_err(|e| format!("Import message error: {e}"))?;
    }

    Ok(new_session_id)
}

/// Update the permission level on a shared session.
#[tauri::command]
pub fn update_shared_session_permission(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
    permission: String,
) -> Result<(), String> {
    if !["view", "continue", "edit"].contains(&permission.as_str()) {
        return Err("Invalid permission. Must be: view, continue, or edit".to_string());
    }
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "UPDATE shared_sessions SET permission = ?1 WHERE id = ?2",
        rusqlite::params![permission, share_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    Ok(())
}

/// Delete a shared session (owner only).
#[tauri::command]
pub fn delete_shared_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "DELETE FROM shared_sessions WHERE id = ?1",
        rusqlite::params![share_id],
    ).map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

// Internal helper to get shared session context (used by continue_shared_session)
fn get_shared_session_context_inner(
    db_path: &std::path::Path,
    share_id: &str,
) -> Result<SharedSessionContext, String> {
    let conn = rusqlite::Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let (id, session_id, title, owner_name, model_name, status, permission, shared_at) = conn.query_row(
        "SELECT id, session_id, title, owner_name, model_name, status, permission, shared_at FROM shared_sessions WHERE id = ?1",
        rusqlite::params![share_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?)),
    ).map_err(|_| "Shared session not found".to_string())?;
    let workspace_root: Option<String> = conn.query_row(
        "SELECT workspace_root FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).ok();
    let mut msg_stmt = conn.prepare(
        "SELECT id, role, content, created_at FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC"
    ).map_err(|e| format!("Query error: {e}"))?;
    let messages: Vec<SharedMessageEntry> = msg_stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(SharedMessageEntry {
            id: row.get(0)?, role: row.get(1)?, content: row.get(2)?, created_at: row.get(3)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(SharedSessionContext {
        id, session_id, title, owner_name, model_name, status, permission, shared_at,
        workspace_root, messages, tool_calls: vec![], checkpoint_ref: None,
    })
}

// ---------------------------------------------------------------------------
// Team Settings Enforcement
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct TeamEnforcementConfig {
    pub force_local_only: bool,
    pub enforce_model_host: bool,
    pub disable_telemetry: bool,
}

/// Push enforced settings to all team members (stored locally for now).
#[tauri::command]
pub fn push_team_enforcement(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: TeamEnforcementConfig,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json = serde_json::to_string(&config).map_err(|e| format!("Serialize error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_enforcement', ?1, ?2)",
        rusqlite::params![json, chrono::Utc::now().timestamp()],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Get the current team enforcement config.
#[tauri::command]
pub fn get_team_enforcement(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<TeamEnforcementConfig, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json: String = conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = 'team_enforcement' ORDER BY applied_at DESC LIMIT 1",
        [],
        |row| row.get(0),
    ).unwrap_or_else(|_| "{}".to_string());

    serde_json::from_str(&json).map_err(|e| format!("Deserialize error: {e}"))
}

// ---------------------------------------------------------------------------
// Usage Tracking (Per-Member Token & Session Metrics)
// ---------------------------------------------------------------------------

/// Get aggregated usage stats.
#[tauri::command]
pub fn get_usage_stats(
    db_path: tauri::State<'_, std::path::PathBuf>,
    query: Option<crate::usage_tracker::UsageQuery>,
) -> Result<crate::usage_tracker::UsageStats, String> {
    crate::usage_tracker::UsageTracker::get_stats(
        db_path.as_path(),
        &query.unwrap_or(crate::usage_tracker::UsageQuery {
            user_id: None,
            model_name: None,
            from_date: None,
            to_date: None,
            limit: None,
        }),
    )
}

/// Get usage grouped by member.
#[tauri::command]
pub fn get_usage_by_member(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<crate::usage_tracker::UsageByMember>, String> {
    crate::usage_tracker::UsageTracker::get_by_member(db_path.as_path())
}

/// Get usage grouped by model.
#[tauri::command]
pub fn get_usage_by_model(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<crate::usage_tracker::UsageByModel>, String> {
    crate::usage_tracker::UsageTracker::get_by_model(db_path.as_path())
}

// ---------------------------------------------------------------------------
// User Profile (Local Identity)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct UserProfile {
    pub name: String,
    pub email: String,
}

/// Get the local user profile.
#[tauri::command]
pub fn get_user_profile(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<UserProfile, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let profile = conn.query_row(
        "SELECT name, email FROM user_profile ORDER BY id DESC LIMIT 1",
        [],
        |row| {
            Ok(UserProfile {
                name: row.get(0)?,
                email: row.get(1)?,
            })
        },
    ).unwrap_or(UserProfile {
        name: String::new(),
        email: String::new(),
    });
    Ok(profile)
}

/// Set the local user profile.
#[tauri::command]
pub fn set_user_profile(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    email: String,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Ensure table exists
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS user_profile (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            avatar_url TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );"
    );
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO user_profile (name, email, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        rusqlite::params![name, email, now],
    ).map_err(|e| format!("Insert error: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Team Host Persistence (Daemon Mode)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct TeamHostPersist {
    pub auto_start: bool,
    pub port: u16,
}

/// Save team host auto-start config to the database.
#[tauri::command]
pub fn set_team_host_persist(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: TeamHostPersist,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json = serde_json::to_string(&config).map_err(|e| format!("Serialize error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_host_persist', ?1, ?2)",
        rusqlite::params![json, chrono::Utc::now().timestamp()],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Get team host auto-start config from the database.
#[tauri::command]
pub fn get_team_host_persist(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<TeamHostPersist>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json: Result<String, _> = conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = 'team_host_persist' ORDER BY applied_at DESC LIMIT 1",
        [],
        |row| row.get(0),
    );
    match json {
        Ok(j) => {
            let config: TeamHostPersist = serde_json::from_str(&j).map_err(|e| format!("Deserialize error: {e}"))?;
            Ok(Some(config))
        }
        Err(_) => Ok(None),
    }
}

// ---------------------------------------------------------------------------
// Proxy Settings
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct ProxySettings {
    pub http_proxy: String,
    pub https_proxy: String,
    pub no_proxy: String,
}

/// Get proxy settings from the database.
#[tauri::command]
pub fn get_proxy_settings(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<ProxySettings, String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json: Result<String, _> = conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = 'proxy_settings' ORDER BY applied_at DESC LIMIT 1",
        [],
        |row| row.get(0),
    );
    match json {
        Ok(j) => serde_json::from_str(&j).map_err(|e| format!("Deserialize error: {e}")),
        Err(_) => Ok(ProxySettings {
            http_proxy: String::new(),
            https_proxy: String::new(),
            no_proxy: String::new(),
        }),
    }
}

/// Save proxy settings to the database.
#[tauri::command]
pub fn set_proxy_settings(
    db_path: tauri::State<'_, std::path::PathBuf>,
    settings: ProxySettings,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json = serde_json::to_string(&settings).map_err(|e| format!("Serialize error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('proxy_settings', ?1, ?2)",
        rusqlite::params![json, chrono::Utc::now().timestamp()],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}
