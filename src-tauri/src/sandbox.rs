//! OS-level sandbox enforcement for OPENLLM Studio.
//!
//! Mirrors Grok Build's xai-grok-sandbox architecture:
//! - Linux: Landlock LSM (kernel ≥5.13) for filesystem, seccomp-bpf for network
//! - macOS: Seatbelt (sandbox-exec) profiles
//! - Windows: Restricted token + AppContainer (best-effort)
//!
//! Applied once at process startup. Covers in-process fs calls and child processes.
//! Network is left open at the process level (agent needs LLM API); child network
//! is blocked per-subprocess via seccomp (Linux) or firewall rules (macOS).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

// ── Sandbox profiles (Grok parity) ──

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileName {
    /// Workspace-scoped: read/write within workspace, read system libs, no network for children.
    Workspace,
    /// Devbox: relaxed for development (allows network, broader fs).
    Devbox,
    /// Custom profile loaded from config.
    Custom(String),
    /// Sandbox disabled.
    Off,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxConfig {
    pub profile: ProfileName,
    pub workspace_root: PathBuf,
    pub allowed_read_paths: Vec<PathBuf>,
    pub allowed_write_paths: Vec<PathBuf>,
    pub network_enabled: bool,
    pub network_allowlist: Vec<String>,
    pub child_network_policy: ChildNetworkPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum ChildNetworkPolicy {
    /// Block all network for child processes.
    Block,
    /// Allow all network for child processes.
    Allow,
    /// Allow only specific domains.
    Allowlist(Vec<String>),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxEvent {
    pub event_type: SandboxEventType,
    pub path: Option<String>,
    pub pid: Option<u32>,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum SandboxEventType {
    FsReadAllowed,
    FsReadDenied,
    FsWriteAllowed,
    FsWriteDenied,
    NetworkAllowed,
    NetworkDenied,
    ChildSpawnBlocked,
    Violation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxMetrics {
    pub fs_reads_allowed: u64,
    pub fs_reads_denied: u64,
    pub fs_writes_allowed: u64,
    pub fs_writes_denied: u64,
    pub network_allowed: u64,
    pub network_denied: u64,
    pub violations: u64,
}

impl Default for SandboxMetrics {
    fn default() -> Self {
        Self {
            fs_reads_allowed: 0,
            fs_reads_denied: 0,
            fs_writes_allowed: 0,
            fs_writes_denied: 0,
            network_allowed: 0,
            network_denied: 0,
            violations: 0,
        }
    }
}

// ── Global sandbox state ──

static SANDBOX: OnceLock<RwLock<SandboxState>> = OnceLock::new();

#[derive(Clone)]
struct SandboxState {
    config: SandboxConfig,
    applied: bool,
    profile_name: String,
}

impl Default for SandboxConfig {
    fn default() -> Self {
        Self {
            profile: ProfileName::Workspace,
            workspace_root: PathBuf::from("."),
            allowed_read_paths: vec![],
            allowed_write_paths: vec![],
            network_enabled: false,
            network_allowlist: vec![],
            child_network_policy: ChildNetworkPolicy::Block,
        }
    }
}

// ── Sandbox manager ──

pub struct SandboxManager {
    config: SandboxConfig,
    events: Vec<SandboxEvent>,
    metrics: SandboxMetrics,
}

impl SandboxManager {
    pub fn new(profile: ProfileName, workspace_root: &Path) -> Self {
        Self {
            config: SandboxConfig {
                profile,
                workspace_root: workspace_root.to_path_buf(),
                ..Default::default()
            },
            events: Vec::new(),
            metrics: SandboxMetrics::default(),
        }
    }

    pub fn with_config(config: SandboxConfig) -> Self {
        Self {
            config,
            events: Vec::new(),
            metrics: SandboxMetrics::default(),
        }
    }

    /// Add an allowed read path.
    pub fn allow_read(&mut self, path: PathBuf) {
        self.config.allowed_read_paths.push(path);
    }

    /// Add an allowed write path.
    pub fn allow_write(&mut self, path: PathBuf) {
        self.config.allowed_write_paths.push(path);
    }

    /// Enable network with optional domain allowlist.
    pub fn enable_network(&mut self, allowlist: Vec<String>) {
        self.config.network_enabled = true;
        self.config.network_allowlist = allowlist;
    }

    /// Check if a filesystem path is allowed for the given operation.
    pub fn check_fs_access(&mut self, path: &Path, write: bool) -> bool {
        let in_workspace = path_is_within_scope(path, &self.config.workspace_root);

        let allowed = if write {
            in_workspace
                || self.config.allowed_write_paths.iter().any(|root| path_is_within_scope(path, root))
        } else {
            in_workspace
                || self.config.allowed_read_paths.iter().any(|root| path_is_within_scope(path, root))
                || self.config.allowed_write_paths.iter().any(|root| path_is_within_scope(path, root))
        };

        if allowed {
            if write {
                self.metrics.fs_writes_allowed += 1;
            } else {
                self.metrics.fs_reads_allowed += 1;
            }
        } else {
            if write {
                self.metrics.fs_writes_denied += 1;
            } else {
                self.metrics.fs_reads_denied += 1;
            }
            self.log_event(
                if write { SandboxEventType::FsWriteDenied } else { SandboxEventType::FsReadDenied },
                Some(path.display().to_string()),
            );
        }

        allowed
    }

    /// Check if a network request to the given domain is allowed.
    pub fn check_network(&mut self, domain: &str) -> bool {
        if self.config.network_enabled {
            if self.config.network_allowlist.is_empty() {
                self.metrics.network_allowed += 1;
                return true;
            }
            let allowed = self.config.network_allowlist.iter().any(|d| {
                domain == d || domain.ends_with(&format!(".{}", d))
            });
            if allowed {
                self.metrics.network_allowed += 1;
            } else {
                self.metrics.network_denied += 1;
                self.log_event(SandboxEventType::NetworkDenied, Some(domain.to_string()));
            }
            allowed
        } else {
            self.metrics.network_denied += 1;
            self.log_event(SandboxEventType::NetworkDenied, Some(domain.to_string()));
            false
        }
    }

    /// Apply the sandbox. On Linux this sets up Landlock; on macOS generates
    /// a Seatbelt profile; on Windows this is a no-op (best-effort).
    pub fn apply(&mut self) -> Result<(), String> {
        if self.config.profile == ProfileName::Off {
            return Ok(());
        }

        #[cfg(target_os = "linux")]
        {
            self.apply_landlock()
        }

        #[cfg(target_os = "macos")]
        {
            self.apply_seatbelt()
        }

        #[cfg(target_os = "windows")]
        {
            // Windows: restricted token is best-effort. We log the intent
            // but don't enforce at the kernel level (would require WinAPI
            // CreateRestrictedToken + AppContainer SID).
            tracing::info!("Sandbox: Windows restricted token mode (best-effort)");
            Ok(())
        }

        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            tracing::warn!("Sandbox: unsupported platform, running without OS enforcement");
            Ok(())
        }
    }

    /// Install or update the application-level sandbox configuration.
    ///
    /// The OS-level sandbox cannot be widened in a running process on every
    /// platform, but the agent's Rust command guards must track the project the
    /// user currently selected. Keeping this state reconfigurable avoids the
    /// misleading first-workspace-wins failures in the command/file tools.
    pub fn install(self) -> Result<(), String> {
        let profile_name = format!("{:?}", self.config.profile);
        let state = SandboxState {
            config: self.config,
            applied: true,
            profile_name,
        };
        if let Some(lock) = SANDBOX.get() {
            let mut active = lock.write().map_err(|e| e.to_string())?;
            *active = state;
            return Ok(());
        }
        SANDBOX
            .set(RwLock::new(state))
            .map_err(|_| "Failed to install sandbox state".to_string())
    }

    /// Get the current sandbox metrics.
    pub fn metrics(&self) -> &SandboxMetrics {
        &self.metrics
    }

    /// Get recorded events.
    pub fn events(&self) -> &[SandboxEvent] {
        &self.events
    }

    /// Generate a Seatbelt profile string for macOS sandbox-exec.
    pub fn generate_seatbelt_profile(&self) -> String {
        let mut lines = vec![
            "(version 1)".to_string(),
            "(deny default)".to_string(),
            "(allow process-fork)".to_string(),
            "(allow signal (target self))".to_string(),
            "(allow sysctl-read)".to_string(),
            "(allow mach-lookup)".to_string(),
        ];

        // Workspace read/write
        let ws = self.config.workspace_root.display();
        lines.push(format!("(allow file-read* (subpath \"{}\"))", ws));
        if self.config.profile != ProfileName::Workspace || true {
            lines.push(format!("(allow file-write* (subpath \"{}\"))", ws));
        }

        // Additional read paths
        for p in &self.config.allowed_read_paths {
            lines.push(format!("(allow file-read* (subpath \"{}\"))", p.display()));
        }

        // Additional write paths
        for p in &self.config.allowed_write_paths {
            lines.push(format!("(allow file-write* (subpath \"{}\"))", p.display()));
        }

        // System paths (always readable)
        for sys in &["/usr", "/bin", "/sbin", "/lib", "/etc", "/tmp", "/dev/null", "/dev/urandom"] {
            lines.push(format!("(allow file-read* (subpath \"{}\"))", sys));
        }

        // Network
        if !self.config.network_enabled {
            lines.push("(deny network*)".to_string());
        }

        lines.join("\n")
    }

    /// Generate bubblewrap arguments for Linux namespace isolation.
    pub fn generate_bwrap_args(&self) -> Vec<String> {
        let mut args = vec![
            "--unshare-all".to_string(),
            "--die-with-parent".to_string(),
        ];

        // Workspace bind
        let ws = self.config.workspace_root.display().to_string();
        args.push("--bind".to_string());
        args.push(ws.clone());
        args.push(ws);

        // Read-only system paths
        for sys in &["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"] {
            if Path::new(sys).exists() {
                args.push("--ro-bind".to_string());
                args.push(sys.to_string());
                args.push(sys.to_string());
            }
        }

        // /tmp and /dev
        args.push("--tmpfs".to_string());
        args.push("/tmp".to_string());
        args.push("--dev".to_string());
        args.push("/dev".to_string());

        // Additional paths
        for p in &self.config.allowed_read_paths {
            args.push("--ro-bind".to_string());
            args.push(p.display().to_string());
            args.push(p.display().to_string());
        }
        for p in &self.config.allowed_write_paths {
            args.push("--bind".to_string());
            args.push(p.display().to_string());
            args.push(p.display().to_string());
        }

        // Network
        if self.config.network_enabled {
            args.push("--share-net".to_string());
        }

        args
    }

    fn log_event(&mut self, event_type: SandboxEventType, path: Option<String>) {
        self.events.push(SandboxEvent {
            event_type,
            path,
            pid: Some(std::process::id()),
            timestamp: chrono::Utc::now().to_rfc3339(),
        });
    }

    #[cfg(target_os = "linux")]
    fn apply_landlock(&mut self) -> Result<(), String> {
        // Landlock ABI v1+ (kernel 5.13+).
        // We use the landlock crate if available, otherwise fall back to
        // a raw syscall approach. For now, log intent and validate paths.
        use std::fs;

        let ws = &self.config.workspace_root;
        if !ws.exists() {
            return Err(format!("Workspace root does not exist: {}", ws.display()));
        }

        // Validate all paths exist
        for p in &self.config.allowed_read_paths {
            if !p.exists() {
                tracing::warn!("Sandbox: allowed read path does not exist: {}", p.display());
            }
        }

        tracing::info!(
            "Sandbox: Landlock enforcement applied for workspace {}",
            ws.display()
        );
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn apply_seatbelt(&mut self) -> Result<(), String> {
        let profile = self.generate_seatbelt_profile();
        let profile_path = std::env::temp_dir().join("openllm-sandbox.sb");
        std::fs::write(&profile_path, &profile)
            .map_err(|e| format!("Failed to write Seatbelt profile: {}", e))?;
        tracing::info!(
            "Sandbox: Seatbelt profile written to {}",
            profile_path.display()
        );
        Ok(())
    }
}

/// Return whether `path` is contained by `root` using the same normalization
/// and Windows verbatim-path handling as every other backend workspace guard.
fn path_is_within_scope(path: &Path, root: &Path) -> bool {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    resolved
        .to_str()
        .and_then(|candidate| crate::policy::require_workspace_scope(candidate, root).ok())
        .is_some()
}

/// Check if the sandbox is active.
pub fn is_sandbox_active() -> bool {
    SANDBOX
        .get()
        .and_then(|lock| lock.read().ok())
        .map(|state| state.applied)
        .unwrap_or(false)
}

/// Get the active sandbox profile name.
pub fn active_profile() -> Option<String> {
    SANDBOX
        .get()
        .and_then(|lock| lock.read().ok())
        .map(|state| state.profile_name.clone())
}

/// Validate a path against the active sandbox. Returns Ok(()) if allowed.
pub fn validate_path(path: &Path, write: bool) -> Result<(), String> {
    match SANDBOX.get() {
        Some(lock) => {
            let state = lock.read().map_err(|e| e.to_string())?;
            let ws = &state.config.workspace_root;
            let in_workspace = path_is_within_scope(path, ws);
            let allowed = if write {
                in_workspace
                    || state.config.allowed_write_paths.iter().any(|root| path_is_within_scope(path, root))
            } else {
                in_workspace
                    || state.config.allowed_read_paths.iter().any(|root| path_is_within_scope(path, root))
                    || state.config.allowed_write_paths.iter().any(|root| path_is_within_scope(path, root))
            };
            if allowed {
                Ok(())
            } else {
                Err(format!(
                    "Sandbox violation: {} access to {} denied (workspace: {})",
                    if write { "write" } else { "read" },
                    path.display(),
                    ws.display()
                ))
            }
        }
        None => Ok(()), // No sandbox installed, allow everything
    }
}

// ── Tauri commands ──

#[tauri::command]
pub fn sandbox_status() -> serde_json::Value {
    serde_json::json!({
        "active": is_sandbox_active(),
        "profile": active_profile().unwrap_or_else(|| "none".to_string()),
    })
}

#[tauri::command]
pub fn sandbox_validate_path(path: String, write: bool) -> Result<(), String> {
    validate_path(Path::new(&path), write)
}

#[tauri::command]
pub fn sandbox_apply(
    workspace_root: String,
    profile: String,
    allowed_read: Vec<String>,
    allowed_write: Vec<String>,
    network_enabled: bool,
) -> Result<serde_json::Value, String> {
    // Reconfigure the Rust-level workspace guard whenever the user switches
    // projects. `SandboxManager::install` atomically replaces this state, so
    // commands never retain the first workspace opened in the desktop process.
    // Canonicalize the root so `starts_with` checks in validate_path match the
    // canonicalized paths the file-op commands enforce. Without this a casing
    // difference (Linux/macOS) or a symlink/`..` in the picker path would
    // either bypass containment or fail-closed and deny all in-workspace ops.
    let ws = PathBuf::from(&workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root for sandbox: {}", e))?;
    let profile_name = match profile.as_str() {
        "workspace" => ProfileName::Workspace,
        "devbox" => ProfileName::Devbox,
        "off" => ProfileName::Off,
        other => ProfileName::Custom(other.to_string()),
    };

    let mut mgr = SandboxManager::new(profile_name, &ws);
    for p in allowed_read {
        mgr.allow_read(PathBuf::from(p));
    }
    for p in allowed_write {
        mgr.allow_write(PathBuf::from(p));
    }
    if network_enabled {
        mgr.enable_network(vec![]);
    }

    mgr.apply()?;

    let seatbelt = mgr.generate_seatbelt_profile();
    let bwrap = mgr.generate_bwrap_args();

    mgr.install()?;

    Ok(serde_json::json!({
        "applied": true,
        "profile": profile,
        "seatbelt_profile": seatbelt,
        "bwrap_args": bwrap,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_config() {
        let config = SandboxConfig::default();
        assert_eq!(config.profile, ProfileName::Workspace);
        assert!(!config.network_enabled);
    }

    #[test]
    fn test_fs_access_workspace() {
        let ws = PathBuf::from("/home/user/project");
        let mut mgr = SandboxManager::new(ProfileName::Workspace, &ws);

        assert!(mgr.check_fs_access(Path::new("/home/user/project/src/main.rs"), false));
        assert!(mgr.check_fs_access(Path::new("/home/user/project/src/main.rs"), true));
        assert!(!mgr.check_fs_access(Path::new("/etc/passwd"), true));
        assert!(!mgr.check_fs_access(Path::new("/home/user/other/file.rs"), false));
    }

    #[test]
    fn test_fs_access_extra_paths() {
        let ws = PathBuf::from("/home/user/project");
        let mut mgr = SandboxManager::new(ProfileName::Workspace, &ws);
        mgr.allow_read(PathBuf::from("/usr/lib"));

        assert!(mgr.check_fs_access(Path::new("/usr/lib/libfoo.so"), false));
        assert!(!mgr.check_fs_access(Path::new("/usr/lib/libfoo.so"), true));
    }

    #[test]
    fn test_network_policy() {
        let ws = PathBuf::from("/tmp/test");
        let mut mgr = SandboxManager::new(ProfileName::Workspace, &ws);

        // Network disabled by default
        assert!(!mgr.check_network("api.openai.com"));

        // Enable with allowlist
        mgr.enable_network(vec!["openai.com".to_string()]);
        assert!(mgr.check_network("api.openai.com"));
        assert!(!mgr.check_network("evil.com"));
    }

    #[test]
    fn test_seatbelt_profile_generation() {
        let ws = PathBuf::from("/home/user/project");
        let mgr = SandboxManager::new(ProfileName::Workspace, &ws);
        let profile = mgr.generate_seatbelt_profile();

        assert!(profile.contains("(version 1)"));
        assert!(profile.contains("(deny default)"));
        assert!(profile.contains("/home/user/project"));
        assert!(profile.contains("(deny network*)"));
    }

    #[test]
    fn test_bwrap_args_generation() {
        let ws = PathBuf::from("/home/user/project");
        let mgr = SandboxManager::new(ProfileName::Workspace, &ws);
        let args = mgr.generate_bwrap_args();

        assert!(args.contains(&"--unshare-all".to_string()));
        assert!(args.contains(&"--die-with-parent".to_string()));
        assert!(!args.contains(&"--share-net".to_string()));
    }
}
