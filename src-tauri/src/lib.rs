// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

// Module declarations
pub mod app_logging;
pub mod audit_logger;
pub mod cluster;
pub mod cluster_commands;
pub mod cluster_tls;
pub mod coding_commands;
pub mod command_gating_tests;
pub mod b2b_tests;
pub mod commands;
pub mod secret_vault;
pub mod telemetry;
pub mod document_parser;
pub mod d1_client;
pub mod db;
pub mod download_manager;
pub mod error;
pub mod file_watcher;
pub mod hardware;
pub mod huggingface;
pub mod it_admin;
pub mod license_manager;
pub mod llama_binaries;
pub mod local_runtime;
pub mod lsp;
pub mod mcp;
pub mod metrics_aggregator;
pub mod model_recommender;
pub mod models;
pub mod model_store;
pub mod optimization;
pub mod permissions;
pub mod prefix_cache;
pub mod policy;
pub mod search_commands;
pub mod secure_key_storage;
pub mod semantic_search;
pub mod skills_commands;
pub mod sso;
pub mod team_client;
pub mod team_host;
pub mod usage_tracker;
pub mod terminal;
pub mod tuner;
pub mod web_commands;

#[cfg(test)]
mod tests;

use crate::error::AppError;
use tauri::Manager;
use tauri::tray::TrayIconBuilder;
use tauri::menu::{Menu, MenuItem};

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

fn cleanup_temp_files(model_root: &std::path::Path) -> Result<(), std::io::Error> {
    for entry in std::fs::read_dir(model_root)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if path.is_file() && (name_str.ends_with(".tmp") || name_str.ends_with(".partial")) {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(())
}

fn is_air_gapped_launch(db_path: &std::path::Path) -> bool {
    if std::env::var("OPENLLM_AIR_GAPPED").ok().map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
        return true;
    }
    let conn = match rusqlite::Connection::open(db_path) {
        Ok(c) => c,
        Err(_) => return false,
    };
    let json: Option<String> = conn
        .query_row("SELECT config_json FROM deployment_config WHERE id = 1", [], |row| row.get(0))
        .ok();
    if let Some(json) = json {
        if let Ok(config) = serde_json::from_str::<crate::it_admin::DeploymentConfig>(&json) {
            return config.air_gap;
        }
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    // Initialize tracing subscriber for structured logging.
    // In debug: all traces go to stderr. In release: filtered by env var.
    {
        use tracing_subscriber::filter::EnvFilter;
        let default_level = if cfg!(debug_assertions) { "info" } else { "warn" };
        let filter = EnvFilter::try_from_default_env()
            .unwrap_or_else(|_| EnvFilter::new(default_level));
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_target(false)
            .try_init();
    }

    println!("=== TAURI APP STARTING ===");
    
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(
                    "sqlite:openllm_studio.db",
                    vec![
                        tauri_plugin_sql::Migration {
                            version: 1,
                            description: "create initial tables",
                            sql: include_str!("../migrations/001_initial_schema.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 2,
                            description: "create optimization settings table",
                            sql: include_str!("../migrations/002_optimization_settings.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 3,
                            description: "create licenses table",
                            sql: include_str!("../migrations/003_licenses.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 4,
                            description: "create hardware_info table",
                            sql: include_str!("../migrations/004_hardware_info.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 5,
                            description: "add is_shared_memory column to hardware_info",
                            sql: include_str!("../migrations/005_is_shared_memory.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 6,
                            description: "add selected_gpu_name column to optimization_settings",
                            sql: include_str!("../migrations/006_selected_gpu_name.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 7,
                            description: "add gpu_mode column to optimization_settings",
                            sql: include_str!("../migrations/007_gpu_mode.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 8,
                            description: "add brave_api_key column to optimization_settings",
                            sql: include_str!("../migrations/008_brave_api_key.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 9,
                            description: "add speculative_decoding and prompt_caching columns to optimization_settings",
                            sql: include_str!("../migrations/009_opt_flags.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 10,
                            description: "add attachment_name column to messages",
                            sql: include_str!("../migrations/010_message_attachment.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 11,
                            description: "add model_download_path column to optimization_settings",
                            sql: include_str!("../migrations/011_model_download_path.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 12,
                            description: "create external_model_paths table",
                            sql: include_str!("../migrations/012_external_model_paths.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 13,
                            description: "create audit_events table",
                            sql: include_str!("../migrations/013_audit_events.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 14,
                            description: "add web search provider and per-provider api key columns to optimization_settings",
                            sql: include_str!("../migrations/013_web_search_providers.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 15,
                            description: "create agent_sessions and agent_messages tables",
                            sql: include_str!("../migrations/014_agent_sessions.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 16,
                            description: "add edited_at and metadata columns to messages",
                            sql: include_str!("../migrations/015_message_metadata.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 17,
                            description: "create licenses_v2 table",
                            sql: include_str!("../migrations/016_licenses_v2.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 18,
                            description: "create usage_counts table",
                            sql: include_str!("../migrations/017_usage_counts.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 19,
                            description: "create semantic search tables",
                            sql: include_str!("../migrations/018_semantic_search.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 20,
                            description: "create team enforcement config table",
                            sql: include_str!("../migrations/019_team_enforcement.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 21,
                            description: "create team collaboration tables",
                            sql: include_str!("../migrations/019_team_tables.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 22,
                            description: "create shared inference endpoints table",
                            sql: include_str!("../migrations/020_shared_inference_endpoints.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 23,
                            description: "create enterprise_config table",
                            sql: include_str!("../migrations/020_enterprise_config.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 24,
                            description: "create saved sessions table",
                            sql: include_str!("../migrations/021_saved_sessions.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 25,
                            description: "create usage_metrics table",
                            sql: include_str!("../migrations/021_usage_metrics.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 26,
                            description: "create git bridge tables",
                            sql: include_str!("../migrations/022_git_bridge.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 27,
                            description: "create user_profile table",
                            sql: include_str!("../migrations/022_user_profile.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 28,
                            description: "create team usage rollup table",
                            sql: include_str!("../migrations/023_team_usage_rollup.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 29,
                            description: "add seat invites and rbac columns",
                            sql: include_str!("../migrations/024_team_rbac.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 30,
                            description: "add data residency config table",
                            sql: include_str!("../migrations/025_data_residency.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 31,
                            description: "create projects table",
                            sql: include_str!("../migrations/026_projects.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 32,
                            description: "add agent message attachment columns",
                            sql: include_str!("../migrations/023_agent_message_attachment.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                    ],
                )
                .build(),
        )
        .setup(|app| {
            // Get the app data directory
            let app_data_dir = app.path().app_data_dir()
                .map_err(|e| AppError::RuntimeError(format!("Failed to get app data directory: {}", e)))?;
            
            // Create the directory if it doesn't exist
            std::fs::create_dir_all(&app_data_dir)
                .map_err(|e| AppError::RuntimeError(format!("Failed to create app data directory: {}", e)))?;

            #[cfg(not(debug_assertions))]
            {
                let (log_redirects, log_path) = app_logging::init_logging(&app_data_dir)
                    .map_err(|e| AppError::RuntimeError(format!("Failed to initialize file logging: {}", e)))?;
                app.manage(log_redirects);
                println!("[SETUP] Log file: {}", log_path.to_string_lossy());
            }

            #[cfg(debug_assertions)]
            println!("[SETUP] Dev mode logging stays on the terminal");

            println!("[SETUP] App data directory: {}", app_data_dir.to_string_lossy());
            
            // Store the database path in app state for easy access
            let db_path = app_data_dir.join("openllm_studio.db");
            println!("[SETUP] Database path: {}", db_path.to_string_lossy());
            
            // Enable WAL mode for better concurrency and crash resilience
            if let Ok(conn) = rusqlite::Connection::open(&db_path) {
                let _ = conn.pragma_update(None, "journal_mode", "WAL");
                let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
                let _ = crate::coding_commands::ensure_all_schema(&conn);
            }
            
            let model_root = app_data_dir.join("models");
            std::fs::create_dir_all(&model_root)
                .map_err(|e| AppError::RuntimeError(format!("Failed to create default model root: {}", e)))?;

            // Resolve the actual model root from user settings (may differ from default)
            let actual_model_root = crate::model_store::models_root_for_app(app.handle())
                .unwrap_or_else(|_| model_root.clone());

            let runtime_root = app.path()
                .resource_dir()
                .unwrap_or_else(|_| app_data_dir.clone())
                .join("llama");
            
            println!("[SETUP] Model root: {}", actual_model_root.to_string_lossy());
            println!("[SETUP] Runtime root: {}", runtime_root.to_string_lossy());
            
            // Clean up orphaned temp files from both default and custom model roots
            let _ = cleanup_temp_files(&model_root);
            let _ = cleanup_temp_files(&actual_model_root);

            // Create and register TeamClient as Arc<TeamClient> so RuntimeManager and
            // commands share one instance.
            let team_client = std::sync::Arc::new(crate::team_client::TeamClient::new());
            app.manage(team_client.clone());
            
            app.manage(local_runtime::RuntimeManager::new(
                actual_model_root,
                runtime_root,
                db_path.clone(),
                Some(team_client.clone()),
            ));
            
            // Apply optimization settings from DB to runtime before any model loads.
            // This ensures users' context/batch/GPU preferences are respected on first model load,
            // not just on subsequent saves via the Settings page.
            {
                let runtime = app.state::<local_runtime::RuntimeManager>();
                if let Ok(conn) = rusqlite::Connection::open(&db_path) {
                    let _ = conn.execute(
                        "CREATE TABLE IF NOT EXISTS optimization_settings (
                            id INTEGER PRIMARY KEY,
                            num_ctx INTEGER NOT NULL DEFAULT 200000,
                            num_gpu INTEGER NOT NULL DEFAULT -1,
                            num_batch INTEGER NOT NULL DEFAULT 512,
                            num_thread INTEGER NOT NULL DEFAULT 8,
                            flash_attention INTEGER NOT NULL DEFAULT 1,
                            speculative_decoding INTEGER NOT NULL DEFAULT 1,
                            prompt_caching INTEGER NOT NULL DEFAULT 1,
                            gpu_mode TEXT NOT NULL DEFAULT 'balanced',
                            selected_gpu_name TEXT,
                            created_at TEXT,
                            updated_at TEXT
                        )",
                        [],
                    );
                    // Read hardware info and apply user's optimization settings as spawn params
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
                        // Prefer user-saved Optimization Settings so Context Length
                        // and related toggles survive app restarts. Fall back to
                        // hardware auto-calc when no settings row exists yet.
                        let spawn_params = match crate::db::get_optimization_settings(&conn) {
                            Ok(settings) => {
                                crate::optimization::OptimizationCalculator::spawn_params_from_settings(
                                    &settings,
                                    Some(&hw_info),
                                )
                            }
                            Err(_) => {
                                crate::optimization::OptimizationCalculator::compute_spawn_params(
                                    &hw_info,
                                )
                            }
                        };
                        println!("[SETUP] Optimization: ctx={} gpu={} batch={} threads={} flash={} speculative={} cache={}",
                            spawn_params.num_ctx, spawn_params.num_gpu, spawn_params.num_batch,
                            spawn_params.num_thread,
                            spawn_params.use_flash_attention,
                            spawn_params.use_speculative_decoding,
                            spawn_params.use_prompt_caching);
                        tauri::async_runtime::block_on(runtime.set_spawn_params(spawn_params));
                    }
                }
            }

            let db_path_clone = db_path.clone();
            let db_path_for_team = db_path.clone();
            app.manage(db_path);

            // Determine whether this launch is air-gapped from environment or deployment config.
            let air_gapped = is_air_gapped_launch(&db_path_for_team);
            tracing::info!("Air-gapped launch: {air_gapped}");
            app.manage(air_gapped);
            
            // Create and register LicenseManager for B2B feature gating
            let license_manager = crate::license_manager::LicenseManager::new(db_path_clone);
            let _ = license_manager.load_from_db();
            app.manage(license_manager);

            // Create team host (stopped by default)
            let team_host = std::sync::RwLock::new(None::<crate::team_host::TeamHost>);
            app.manage(team_host);

            // Ensure team host tables exist
            let _ = crate::team_host::ensure_tables(&db_path_for_team);

            // Register ComplianceSuite for data residency tracking

            // Auto-restart team host if configured for daemon mode
            let db_path_host = db_path_for_team.clone();
            if let Ok(conn) = rusqlite::Connection::open(&db_path_host) {
                let json: Result<String, _> = conn.query_row(
                    "SELECT value FROM enterprise_config WHERE key = 'team_host_persist' ORDER BY applied_at DESC LIMIT 1",
                    [],
                    |row| row.get(0),
                );
                if let Ok(j) = json {
                    if let Ok(config) = serde_json::from_str::<crate::commands::TeamHostPersist>(&j) {
                        if config.auto_start {
                            println!("[Setup] Auto-starting team host on port {}", config.port);
                            let mut host = crate::team_host::TeamHost::new(db_path_host);
                            // block_on is used elsewhere in this setup closure for async init work
                            let result = tauri::async_runtime::block_on(host.start(config.port));
                            match result {
                                Ok(token) => {
                                    println!("[Setup] Team host auto-started with token {token}");
                                    if let Ok(mut guard) = app.state::<std::sync::RwLock<Option<crate::team_host::TeamHost>>>().write() {
                                        *guard = Some(host);
                                    }
                                }
                                Err(e) => println!("[Setup] Team host auto-start failed: {e}"),
                            }
                        }
                    }
                }
            }
            
            // Create and store download manager
            let download_manager = download_manager::DownloadManager::new();
            app.manage(download_manager);
            
            // Create terminal manager
            app.manage(terminal::TerminalManager::new());

            // Create process manager for background process monitoring
            app.manage(terminal::ProcessManager::new());
            
            // Create file watcher manager for instant workspace sync
            app.manage(file_watcher::FileWatcherManager::new());

            // Workspace root state used by backend scope guards.
            app.manage(crate::policy::WorkspaceState::new());

            // Create MCP manager for external tool integration
            // Servers are started lazily on the first tool call or tools/list request.
            let mcp_manager = mcp::McpManager::new(db_path_for_team.clone());
            app.manage(mcp_manager);

            // Create LSP manager for code intelligence
            app.manage(lsp::LspManager::new());
            
            // Setup system tray with the same icon as the titlebar
            let quit_item = MenuItem::with_id(app, "quit", "Quit OpenLLM Studio", true, None::<&str>)?;
            let show_item = MenuItem::with_id(app, "show", "Show Window", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
            
            let icon = app.default_window_icon()
                .ok_or_else(|| AppError::RuntimeError("No default window icon available".to_string()))?
                .clone();
            let _tray = TrayIconBuilder::new()
                .icon(icon)
                .tooltip("OpenLLM Studio")
                .menu(&menu)
                .on_menu_event(|app, event| {
                    match event.id.as_ref() {
                        "quit" => {
                            app.exit(0);
                        }
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click { .. } = event {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;
            
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            commands::get_db_path,
            commands::set_clipboard_text,
            commands::check_ollama_health,
            commands::fetch_release_manifest,
            commands::list_models,
            commands::get_loaded_model,
            commands::get_conversations,
            commands::create_conversation,
            commands::update_conversation,
            commands::delete_conversation,
            commands::get_messages,
            commands::pull_model,
            commands::pull_model_with_retry,
            commands::send_chat_message,
            commands::stop_chat_generation,
            commands::runtime_bench,
            commands::runtime_version,
            commands::delete_model,
            commands::save_message,
            commands::detect_hardware,
            commands::detect_hardware_cached,
            commands::search_hf_models,
            commands::get_hf_model_files,
            commands::get_hf_model_details,
            commands::download_hf_model,
            commands::cancel_hf_download,
            commands::pause_hf_download,
            commands::validate_hf_token,
            commands::get_optimization_settings,
            commands::save_optimization_settings,
            commands::get_models_root_path,
            commands::set_models_root_path,
            commands::add_external_model_path,
            commands::remove_external_model_path,
            commands::get_external_model_paths,
            commands::test_ollama_registration,
            commands::ollama_chat,
            commands::get_model_recommendations,
            commands::get_recommended_binary,
            commands::get_binary_statuses,
            commands::download_binary,
            commands::is_binary_installed,
            coding_commands::open_folder_dialog,
            coding_commands::open_file_dialog,
            coding_commands::read_workspace_file,
            coding_commands::write_workspace_file,
            coding_commands::list_workspace_files,
            coding_commands::apply_diff,
            coding_commands::search_code,
            coding_commands::coding_agent_chat,
            coding_commands::run_linter,
            coding_commands::create_agent_session,
            coding_commands::list_agent_sessions,
            coding_commands::get_agent_messages,
            coding_commands::save_agent_message,
            coding_commands::clear_agent_messages,
            coding_commands::rename_agent_session,
            coding_commands::delete_agent_session,
            coding_commands::save_agent_session,
            coding_commands::list_saved_sessions,
            coding_commands::delete_saved_session,
            coding_commands::restore_agent_session,
            coding_commands::upsert_project,
            coding_commands::list_projects,
            coding_commands::delete_project,
            coding_commands::create_workspace_directory,
            coding_commands::delete_workspace_path,
            coding_commands::rename_workspace_path,
            coding_commands::duplicate_workspace_path,
            coding_commands::git_checkpoint,
            coding_commands::git_undo_checkpoint,
            coding_commands::run_git_command,
            commands::git_get_status,
            commands::git_create_branch,
            commands::git_commit_changes,
            commands::git_push_branch,
            commands::git_pull_branch,
            commands::git_create_pull_request,
            coding_commands::agent_log,
            coding_commands::list_projects,
            coding_commands::upsert_project,
            coding_commands::delete_project,
            terminal::terminal_create,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            terminal::terminal_run_command,
            terminal::terminal_start_process,
            terminal::terminal_kill_owned_processes,
            terminal::terminal_read_process_output,
            terminal::terminal_kill_process,
            terminal::terminal_list_processes,
            file_watcher::start_workspace_watch,
            file_watcher::stop_workspace_watch,
            search_commands::glob_search,
            search_commands::grep_search,
            search_commands::run_tests,
            semantic_search::get_embedding_models,
            semantic_search::index_workspace_command,
            semantic_search::semantic_search_command,
            coding_commands::tool_semantic_search,
            coding_commands::load_permissions,
            coding_commands::save_permission,
            web_commands::web_fetch,
            web_commands::web_search,
            mcp::commands::mcp_list_servers,
            mcp::commands::mcp_start_all,
            mcp::commands::mcp_start_server,
            mcp::commands::mcp_stop_server,
            mcp::commands::mcp_test_connection,
            mcp::commands::mcp_list_tools,
            mcp::commands::mcp_call_tool,
            mcp::commands::mcp_get_config,
            mcp::commands::mcp_get_project_overrides,
            mcp::commands::mcp_import_from_claude_cursor,
            mcp::commands::mcp_encrypt_secret,
            mcp::commands::mcp_decrypt_secret,
            mcp::commands::mcp_save_config,
            telemetry::set_telemetry_opt_in,
            telemetry::get_telemetry_opt_in,
            telemetry::get_telemetry_summary,
            skills_commands::list_global_skills,
            skills_commands::add_global_skill_to_project,
            skills_commands::create_global_skill,
            skills_commands::read_global_skill,
            skills_commands::global_skills_dir,
            skills_commands::migrate_legacy_skills,
            skills_commands::import_skill_from_path,
            lsp::commands::lsp_start_server,
            lsp::commands::lsp_stop_server,
            lsp::commands::lsp_go_to_definition,
            lsp::commands::lsp_find_references,
            lsp::commands::lsp_hover,
            lsp::commands::lsp_document_symbols,
            lsp::commands::lsp_workspace_symbols,
            lsp::commands::lsp_detect_language,
            document_parser::parse_document,
            // B2B license commands
            commands::activate_license,
            commands::get_license_info,
            commands::get_feature_flags,
            commands::get_whop_checkout_url,
            commands::handle_whop_webhook,
            commands::validate_license_periodic,
            // Team host commands
            commands::start_team_host,
            commands::stop_team_host,
            commands::get_team_host_status,
            commands::connect_team_host,
            commands::disconnect_team_host,
            commands::is_using_remote_host,
            // Admin / compliance commands
            commands::query_audit_events,
            commands::export_audit_events,
            commands::set_air_gap_mode,
            commands::check_url_allowed,
            commands::generate_access_control_report,
            commands::generate_soc2_evidence_package,
            commands::render_custom_compliance_report,
            commands::log_access_event,
            commands::get_data_residency_config,
            commands::set_data_residency_config,

            commands::list_agent_sessions_count,
            // Team member management
            commands::list_team_members,
            commands::invite_team_member,
            commands::revoke_seat,
            commands::update_member_role,
            // Prompt library
            commands::list_prompts,
            commands::create_prompt,
            commands::delete_prompt,
            commands::update_prompt,
            commands::get_prompt_versions,
            commands::rollback_prompt,
            // Model registry
            commands::list_published_models,
            commands::publish_model_to_registry,
            commands::unpublish_model,

            // Shared sessions
            commands::list_shared_sessions,
            commands::share_agent_session,
            commands::share_agent_session_full,
            commands::get_shared_session_context,
            commands::continue_shared_session,
            commands::update_shared_session_permission,
            commands::delete_shared_session,
            // Settings enforcement
            commands::push_team_enforcement,
            commands::update_team_enforcement_config,
            commands::get_team_enforcement,
            commands::get_team_enforcement_config,
            // Shared inference endpoints
            commands::list_shared_inference_endpoints,
            commands::save_shared_inference_endpoint,
            commands::delete_shared_inference_endpoint,
            // Usage tracking
            commands::get_usage_stats,
            commands::get_usage_by_member,
            commands::get_usage_by_model,
            commands::get_team_billing_stats,
            // User profile
            commands::get_user_profile,
            commands::set_user_profile,
            // Team host persistence
            commands::get_team_host_persist,
            commands::set_team_host_persist,
            // Proxy settings
            commands::get_proxy_settings,
            commands::set_proxy_settings,
            // ─── Cluster Mode (Team/Enterprise) ───
            cluster_commands::add_worker_by_ip,
            cluster_commands::discover_workers,
            cluster_commands::list_workers,
            cluster_commands::remove_worker,
            cluster_commands::regenerate_worker_token,
            cluster_commands::get_cluster_status,
            cluster_commands::get_cluster_metrics,
            cluster_commands::get_cluster_audit_log,
            cluster_commands::get_cluster_tls_state,
            cluster_commands::rotate_cluster_tls,
            cluster_commands::set_cluster_mode_enabled,
            // ─── SSO (Enterprise) ───
            sso::configure_sso,
            sso::get_sso_config,
            sso::is_sso_enabled,
            sso::begin_oidc_auth,
            sso::complete_oidc_auth,
            sso::process_saml_response,
            sso::get_sso_session,
            sso::has_valid_sso_session,
            sso::sso_sign_out,
            // ─── IT Administration (Enterprise) ───
            it_admin::apply_deployment_config_command,
            it_admin::load_deployment_config_command,
            it_admin::get_auto_update_config_command,
            it_admin::set_auto_update_config_command,
            it_admin::generate_it_usage_report_command,
            it_admin::get_proxy_config_command,
            it_admin::export_gpo_template_command,
            // ─── Message management ───
            commands::delete_message,
            commands::update_message,
            commands::save_message_with_id,
            // ─── Settings Enforcement views + GDPR data portability ───
            commands::sync_team_enforcement,
            commands::get_enforced_restrictions,
            commands::check_feature_allowed,
            commands::export_user_data,
            commands::erase_user_data,
            // ─── Team seat lifecycle + compliance reports ───
            commands::list_team_seats,
            commands::invite_team_seat,
            commands::revoke_team_seat,
            commands::transfer_team_seat,
            commands::activate_team_seat,
            commands::get_seat_info,
            commands::generate_gdpr_report,
            commands::generate_hipaa_report,
            commands::generate_data_residency_report,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
