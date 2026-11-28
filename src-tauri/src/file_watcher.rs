use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use notify::event::ModifyKind;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Emitter;

/// Debounced file watcher that emits a single Tauri event per burst of changes.
/// Uses platform-native APIs (ReadDirectoryChangesW on Windows, FSEvents on macOS,
/// inotify/kqueue on Linux) for instant notification.
pub struct FileWatcherManager {
    /// Active watchers keyed by normalized workspace root path
    watchers: Arc<Mutex<HashMap<String, RecommendedWatcher>>>,
}

/// Normalize a path for use as a HashMap key. On Windows, paths are
/// case-insensitive, so we lowercase the path to prevent duplicate
/// watchers when the frontend sends the same path with different casing
/// (e.g. "c:/Users/..." vs "c:/users/...").
#[cfg(target_os = "windows")]
fn normalize_watch_key(path: &str) -> String {
    path.to_lowercase().replace('\\', "/")
}

#[cfg(not(target_os = "windows"))]
fn normalize_watch_key(path: &str) -> String {
    path.to_string()
}

impl FileWatcherManager {
    pub fn new() -> Self {
        Self {
            watchers: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Start watching a workspace directory. Emits `workspace-changed` Tauri events
    /// with a debounce of ~150ms so rapid bulk changes (git checkout, agent writes)
    /// coalesce into a single refresh.
    pub fn watch(&self, app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
        let mut watchers = self.watchers.lock().map_err(|e| e.to_string())?;
        let key = normalize_watch_key(&path);

        // Stop any existing watcher for this workspace (case-insensitive match)
        if watchers.remove(&key).is_some() {
            println!("[WATCHER] Replacing existing watcher for {}", path);
        }

        let workspace_path = path.clone();
        let _watchers_arc = self.watchers.clone();

        // Debounce state: last emit time + pending flag
        let last_emit: Arc<Mutex<Instant>> = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10)));

        let watcher = RecommendedWatcher::new(
            move |res: Result<Event, notify::Error>| {
                match res {
                    Ok(event) => {
                        // Filter out noisy events (access, metadata-only)
                        let is_content_change = event.kind.is_create()
                            || event.kind.is_modify()
                            || event.kind.is_remove()
                            || matches!(event.kind, notify::EventKind::Modify(ModifyKind::Name(_)));

                        if !is_content_change {
                            return;
                        }

                        // Debounce: only emit if it's been >150ms since last emit
                        let should_emit = {
                            let mut last = last_emit.lock().unwrap();
                            let now = Instant::now();
                            if now.duration_since(*last) > Duration::from_millis(150) {
                                *last = now;
                                true
                            } else {
                                false
                            }
                        };

                        if should_emit {
                            let paths: Vec<String> = event
                                .paths
                                .iter()
                                .filter_map(|p| p.to_str().map(|s| s.to_string()))
                                .collect();

                            let _ = app_handle.emit(
                                "workspace-changed",
                                serde_json::json!({
                                    "workspace": &workspace_path,
                                    "paths": paths,
                                    "kind": format!("{:?}", event.kind),
                                }),
                            );
                        }
                    }
                    Err(e) => {
                        eprintln!("[WATCHER] Error: {}", e);
                    }
                }
            },
            Config::default().with_poll_interval(Duration::from_secs(2)),
        )
        .map_err(|e| format!("Failed to create watcher: {}", e))?;

        // Insert into map and start watching
        watchers.insert(key.clone(), watcher);

        // Need to drop the lock before calling watch() since the watcher callback
        // may be called immediately
        drop(watchers);

        // Re-acquire and start watching
        let mut watchers = self.watchers.lock().map_err(|e| e.to_string())?;
        if let Some(w) = watchers.get_mut(&key) {
            w.watch(Path::new(&path), RecursiveMode::Recursive)
                .map_err(|e| format!("Failed to watch path: {}", e))?;
        }

        println!("[WATCHER] Now watching: {}", path);
        Ok(())
    }

    /// Stop watching a workspace directory.
    pub fn unwatch(&self, path: &str) -> Result<(), String> {
        let mut watchers = self.watchers.lock().map_err(|e| e.to_string())?;
        let key = normalize_watch_key(path);
        if watchers.remove(&key).is_some() {
            println!("[WATCHER] Stopped watching: {}", path);
        }
        Ok(())
    }
}

/// Tauri command: start watching a workspace directory.
#[tauri::command]
pub async fn start_workspace_watch(
    app_handle: tauri::AppHandle,
    state: tauri::State<'_, FileWatcherManager>,
    workspace_root: String,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let canonical_root = workspace_state.require_workspace(&workspace_root)?;
    // Cache the canonicalized workspace root so validate_path doesn't
    // re-canonicalize on every call (causes OneDrive/case mismatch errors).
    crate::coding_commands::set_cached_workspace_root(&canonical_root);
    state.watch(app_handle, canonical_root.to_string_lossy().into_owned())
}

/// Tauri command: stop watching a workspace directory.
#[tauri::command]
pub async fn stop_workspace_watch(
    state: tauri::State<'_, FileWatcherManager>,
    workspace_root: String,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let canonical_root = workspace_state.require_workspace(&workspace_root)?;
    state.unwatch(&canonical_root.to_string_lossy())
}
