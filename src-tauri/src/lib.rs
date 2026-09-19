// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

// Module declarations
pub mod app_logging;
pub mod coding_commands;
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
pub mod license_manager;
pub mod llama_binaries;
pub mod local_runtime;
pub mod lsp;
pub mod mcp;
pub mod model_recommender;
pub mod models;
pub mod model_store;
pub mod optimization;
pub mod permissions;
pub mod policy;
pub mod sandbox;
pub mod search_commands;
pub mod skills_commands;
pub mod team_client;
pub mod team_host;
pub mod usage_tracker;
pub mod terminal;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    // APP-03: Capture panics to a log file. Packaged Tauri webviews hide stderr,
    // so without this an unwrap() crash is invisible to users and support.
    {
        let panic_log_path = std::env::temp_dir().join("openllm-studio-panic.log");
        std::panic::set_hook(Box::new(move |info| {
            let thread = std::thread::current();
            let name = thread.name().unwrap_or("<unnamed>");
            let location = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".into());
            let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "Box<Any>".to_string()
            };
            let line = format!(
                "[{}] PANIC in thread '{}': {} @ {}\n",
                chrono::Utc::now().to_rfc3339(),
                name,
                payload,
                location
            );
            eprintln!("{}", line.trim_end());
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&panic_log_path)
            {
                use std::io::Write;
                let _ = f.write_all(line.as_bytes());
            }
        }));
    }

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
        .plugin(tauri_plugin_updater::Builder::new().build())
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
                            description: "add web search provider and per-provider api key columns to optimization_settings",
                            sql: include_str!("../migrations/013_web_search_providers.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 14,
                            description: "create agent_sessions and agent_messages tables",
                            sql: include_str!("../migrations/014_agent_sessions.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 15,
                            description: "add edited_at and metadata columns to messages",
                            sql: include_str!("../migrations/015_message_metadata.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 16,
                            description: "create licenses_v2 table",
                            sql: include_str!("../migrations/016_licenses_v2.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 17,
                            description: "create usage_counts table",
                            sql: include_str!("../migrations/017_usage_counts.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 18,
                            description: "create audit_events table",
                            sql: include_str!("../migrations/018_audit_events.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 19,
                            description: "create team collaboration tables",
                            sql: include_str!("../migrations/019_team_tables.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 20,
                            description: "create enterprise_config table",
                            sql: include_str!("../migrations/020_enterprise_config.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 21,
                            description: "create usage_metrics table",
                            sql: include_str!("../migrations/021_usage_metrics.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 22,
                            description: "create user_profile table",
                            sql: include_str!("../migrations/022_user_profile.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 23,
                            description: "add attachment_name column to agent_messages",
                            sql: include_str!("../migrations/023_agent_message_attachment.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 24,
                            description: "record idempotent optimization cache, fit, and MoE repair",
                            sql: include_str!("../migrations/024_l1_kv_fit_moe.sql"),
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

            // Pre-migration safety net (P2-2): snapshot the DB once per app
            // version before any schema change, so a botched migration can
            // always be rolled back from Settings → Backup.
            if db_path.exists() {
                let backups_dir = app_data_dir.join("backups");
                let marker = backups_dir.join(format!(".pre-migration-{}", env!("CARGO_PKG_VERSION")));
                if std::fs::create_dir_all(&backups_dir).is_ok() && !marker.exists() {
                    let snapshot = backups_dir
                        .join(format!("pre-migration-{}.db", env!("CARGO_PKG_VERSION")));
                    if !snapshot.exists() {
                        if let Ok(conn) = rusqlite::Connection::open(&db_path) {
                            let _ = rusqlite::Connection::open(&snapshot).and_then(|mut snapshot_conn| {
                                let mut backup =
                                    rusqlite::backup::Backup::new(&conn, &mut snapshot_conn)?;
                                backup.run_to_completion(
                                    5,
                                    std::time::Duration::from_millis(250),
                                    None,
                                )
                            });
                        }
                    }
                    let _ = std::fs::write(&marker, chrono::Utc::now().to_rfc3339());
                }
            }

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
            println!("[SETUP] step: cleanup_temp_files...");
            let _ = cleanup_temp_files(&model_root);
            let _ = cleanup_temp_files(&actual_model_root);
            println!("[SETUP] step: RuntimeManager::new...");
            app.manage(local_runtime::RuntimeManager::new(actual_model_root, runtime_root, db_path.clone()));
            println!("[SETUP] step: runtime manager registered");
            
            // Apply optimization settings from DB to runtime before any model loads.
            // This ensures users' context/batch/GPU preferences are respected on first model load,
            // not just on subsequent saves via the Settings page.
            {
                println!("[SETUP] step: optimization block start");
                let runtime = app.state::<local_runtime::RuntimeManager>();
                println!("[SETUP] step: opening settings db...");
                if let Ok(conn) = rusqlite::Connection::open(&db_path) {
                    println!("[SETUP] step: settings db opened");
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
                    println!("[SETUP] step: optimization table ensured");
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
            println!("[SETUP] step: db managed");
            
            // Create and register LicenseManager for B2B feature gating
            println!("[SETUP] step: LicenseManager::new...");
            let license_manager = crate::license_manager::LicenseManager::new(db_path_clone);
            println!("[SETUP] step: load_from_db...");
            let _ = license_manager.load_from_db();
            println!("[SETUP] step: license loaded");
            app.manage(license_manager);

            println!("[SETUP] step: team host state...");
            // Create team host (stopped by default) and client
            let team_host = std::sync::RwLock::new(None::<crate::team_host::TeamHost>);
            app.manage(team_host);
            app.manage(crate::team_client::TeamClient::new());

            // Ensure team host tables exist
            println!("[SETUP] step: ensure_tables...");
            let _ = crate::team_host::ensure_tables(&db_path_for_team);
            println!("[SETUP] step: team tables ensured");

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
            
            println!("[SETUP] step: managers...");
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

            // Create MCP manager for external tool integration.
            // Servers are started lazily on the first tool call or tools/list request.
            let mcp_manager = mcp::McpManager::new();
            app.manage(mcp_manager);
            println!("[SETUP] step: mcp ok");

            // Create LSP manager for code intelligence
            app.manage(lsp::LspManager::new());
            println!("[SETUP] step: lsp ok");
            
            // Setup system tray with the same icon as the titlebar.
            // HANG FIX (2026-08-22): TrayIconBuilder::build blocked indefinitely on
            // this machine (shell notification-area deadlock), stalling the whole
            // setup closure BEFORE invoke_handler registration — the webview loaded
            // but every command hung, producing a permanent white screen. The tray
            // is cosmetic: build it off-thread after setup and never let it fail
            // startup. Markers left in until root cause is confirmed upstream.
            println!("[SETUP] step: spawning tray thread...");
            {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    let tray_result = (|| -> Result<(), tauri::Error> {
                        let quit_item = MenuItem::with_id(&app_handle, "quit", "Quit OpenLLM Studio", true, None::<&str>)?;
                        let show_item = MenuItem::with_id(&app_handle, "show", "Show Window", true, None::<&str>)?;
                        let menu = Menu::with_items(&app_handle, &[&show_item, &quit_item])?;
                        let icon = match app_handle.default_window_icon() {
                            Some(i) => i.clone(),
                            None => {
                                eprintln!("[SETUP] no default window icon; tray skipped");
                                return Ok(());
                            }
                        };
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
                            .build(&app_handle)?;
                        println!("[SETUP] tray built");
                        Ok(())
                    })();
                    if let Err(e) = tray_result {
                        eprintln!("[SETUP] tray setup failed (non-fatal): {e}");
                    }
                });
            }
            println!("[SETUP] step: tray spawned, setup complete");
            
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
            commands::save_message_with_id,
            commands::update_message,
            commands::delete_message,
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
            coding_commands::truncate_agent_messages,
            coding_commands::rename_agent_session,
            coding_commands::delete_agent_session,
            coding_commands::create_workspace_directory,
            coding_commands::delete_workspace_path,
            coding_commands::rename_workspace_path,
            coding_commands::duplicate_workspace_path,
            coding_commands::git_checkpoint,
            coding_commands::git_commit_workspace,
            coding_commands::run_git_command,
            coding_commands::run_checkpoint_git_command,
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
            coding_commands::load_permissions,
            coding_commands::save_permission,
            policy::set_workspace_root,
            policy::clear_workspace_root,
            sandbox::sandbox_status,
            sandbox::sandbox_apply,
            sandbox::sandbox_clear,
            sandbox::sandbox_validate_path,
            app_logging::get_crash_log,
            app_logging::report_crash,
            commands::backup_database,
            commands::list_database_backups,
            commands::restore_database,
            commands::delete_database_backup,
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
            skills_commands::import_skills_from_path,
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
            // Team host commands
            commands::start_team_host,
            commands::stop_team_host,
            commands::get_team_host_status,
            // Admin / compliance commands
            commands::query_audit_events,
            commands::list_agent_sessions_count,
            // Team member management
            commands::list_team_members,
            commands::invite_team_member,
            commands::revoke_team_member,
            // Prompt library
            commands::list_prompts,
            commands::create_prompt,
            commands::delete_prompt,
            // Model registry
            commands::list_published_models,
            commands::publish_model_to_registry,
            commands::unpublish_model,
            // Shared sessions
            commands::list_shared_sessions,
            commands::share_agent_session,
            // Settings enforcement
            commands::push_team_enforcement,
            commands::get_team_enforcement,
            // Usage tracking
            commands::get_usage_stats,
            commands::get_usage_by_member,
            commands::get_usage_by_model,
            // User profile
            commands::get_user_profile,
            commands::set_user_profile,
            // Team host persistence
            commands::get_team_host_persist,
            commands::set_team_host_persist,
            // Proxy settings
            commands::get_proxy_settings,
            commands::set_proxy_settings,
            // Agent personas
            commands::get_personas,
            commands::save_personas,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
