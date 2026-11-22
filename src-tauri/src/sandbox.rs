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
#[cfg(target_os = "linux")]
use std::process::Command;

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
    active: bool,
    profile_name: String,
    child_enforcement: ChildEnforcementState,
}

#[derive(Clone, Debug)]
struct ChildEnforcementState {
    available: bool,
    backend: String,
    reason: Option<String>,
}

impl ChildEnforcementState {
    fn available(backend: impl Into<String>) -> Self {
        Self {
            available: true,
            backend: backend.into(),
            reason: None,
        }
    }

    fn unavailable(backend: impl Into<String>, reason: impl Into<String>) -> Self {
        Self {
            available: false,
            backend: backend.into(),
            reason: Some(reason.into()),
        }
    }
}

/// A command rewritten to execute inside the active OS-level child sandbox.
///
/// The wrapper is intentionally represented as argv rather than a shell
/// string. This keeps the containment boundary independent of command text and
/// prevents quoting or redirection from escaping the wrapper.
#[derive(Debug, Clone)]
pub struct ChildSandboxCommand {
    pub program: String,
    pub args: Vec<String>,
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
    child_enforcement: ChildEnforcementState,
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
            child_enforcement: ChildEnforcementState::unavailable(
                "not-applied",
                "The sandbox policy has not been applied",
            ),
        }
    }

    pub fn with_config(config: SandboxConfig) -> Self {
        Self {
            config,
            events: Vec::new(),
            metrics: SandboxMetrics::default(),
            child_enforcement: ChildEnforcementState::unavailable(
                "not-applied",
                "The sandbox policy has not been applied",
            ),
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

    /// Validate that the selected child enforcement mechanism is available.
    ///
    /// The desktop process itself stays outside the child sandbox because it
    /// must serve the UI and model providers. Every agent-created child is
    /// wrapped by `wrap_child_command` below.
    pub fn apply(&mut self) -> Result<(), String> {
        if self.config.profile == ProfileName::Off {
            self.child_enforcement = ChildEnforcementState::unavailable(
                "disabled",
                "The workspace sandbox profile is disabled",
            );
            return Ok(());
        }

        #[cfg(target_os = "linux")]
        {
            return self.apply_landlock();
        }

        #[cfg(target_os = "macos")]
        {
            return self.apply_seatbelt();
        }

        #[cfg(target_os = "windows")]
        {
            self.child_enforcement = ChildEnforcementState::unavailable(
                "windows-restricted-token",
                "Windows child sandbox enforcement is not available in this build",
            );
            return Ok(());
        }

        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            self.child_enforcement = ChildEnforcementState::unavailable(
                "unsupported",
                "Workspace child sandbox is not supported on this platform",
            );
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
        let active = self.config.profile != ProfileName::Off;
        let state = SandboxState {
            config: self.config,
            applied: true,
            active,
            profile_name,
            child_enforcement: self.child_enforcement,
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
        let ws = seatbelt_path_literal(&self.config.workspace_root);
        lines.push(format!("(allow file-read* (subpath \"{}\"))", ws));
        lines.push(format!("(allow file-write* (subpath \"{}\"))", ws));

        // Additional read paths
        for p in &self.config.allowed_read_paths {
            lines.push(format!(
                "(allow file-read* (subpath \"{}\"))",
                seatbelt_path_literal(p)
            ));
        }

        // Additional write paths
        for p in &self.config.allowed_write_paths {
            lines.push(format!(
                "(allow file-write* (subpath \"{}\"))",
                seatbelt_path_literal(p)
            ));
        }

        // System libraries and only the small set of configuration/device
        // files ordinary toolchains need. Do not expose host /etc or /tmp.
        for sys in [
            "/usr", "/bin", "/sbin", "/lib", "/dev/null", "/dev/urandom",
            "/etc/hosts", "/etc/resolv.conf", "/etc/nsswitch.conf", "/etc/passwd", "/etc/group",
        ] {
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
        self.generate_bwrap_args_for_cwd(&self.config.workspace_root)
    }

    #[cfg(target_os = "linux")]
    fn generate_bwrap_args_for_cwd(&self, cwd: &Path) -> Vec<String> {
        let mut args = vec![
            "--die-with-parent".to_string(),
            "--unshare-user".to_string(),
            "--unshare-pid".to_string(),
            "--unshare-uts".to_string(),
            "--unshare-ipc".to_string(),
            "--new-session".to_string(),
        ];

        // Keep the workspace as the only mutable host tree visible to a child.
        // The namespace's /tmp is empty, so absolute paths and redirects
        // outside the workspace cannot reach the host filesystem. We keep the
        // workspace at its original absolute path so tools that receive an
        // absolute workspace path continue to work.
        push_dir_once(&mut args, Path::new("/tmp"));
        args.extend([
            "--tmpfs".to_string(),
            "/sandbox-tmp".to_string(),
        ]);
        let ws = self.config.workspace_root.display().to_string();
        ensure_parent_dirs(&mut args, &self.config.workspace_root);
        args.extend([
            "--bind".to_string(),
            ws.clone(),
            ws,
        ]);

        // Runtime libraries and tools are readable but never writable. Do not
        // bind /home, /root, or the host /tmp wholesale.
        for sys in ["/usr", "/usr/local"] {
            push_ro_bind_if_exists(&mut args, Path::new(sys));
        }
        // Debian-like systems expose /bin, /lib and /sbin as symlinks into
        // /usr. Binding those symlinks as host paths leaves their targets
        // absent in bubblewrap's fresh root; recreate the safe aliases after
        // mounting /usr instead.
        for (source, target) in [
            ("/usr/bin", "/bin"),
            ("/usr/sbin", "/sbin"),
            ("/usr/lib", "/lib"),
            ("/usr/lib64", "/lib64"),
        ] {
            if Path::new(source).exists() {
                args.extend([
                    "--symlink".to_string(),
                    source.to_string(),
                    target.to_string(),
                ]);
            }
        }
        args.extend([
            "--proc".to_string(),
            "/proc".to_string(),
            "--dev".to_string(),
            "/dev".to_string(),
        ]);

        // A minimal /etc is enough for ordinary local tools without exposing
        // host secrets such as /etc/shadow or arbitrary service credentials.
        args.push("--dir".to_string());
        args.push("/etc".to_string());
        for file in [
            "/etc/hosts",
            "/etc/resolv.conf",
            "/etc/nsswitch.conf",
            "/etc/passwd",
            "/etc/group",
        ] {
            push_ro_bind_if_exists(&mut args, Path::new(file));
        }

        // Toolchains are commonly installed in user-owned bin directories.
        // Expose only the toolchain directories, not the user's home tree.
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            for relative in [
                PathBuf::from(".cargo/bin"),
                PathBuf::from(".rustup"),
                PathBuf::from(".local/bin"),
            ] {
                let host = home.join(&relative);
                if host.exists() {
                    let target = Path::new("/").join(&home).join(relative);
                    ensure_parent_dirs(&mut args, &target);
                    push_ro_bind(&mut args, &host, &target, true);
                }
            }
        }

        // Only paths already validated by sandbox_apply may be mounted here.
        for path in &self.config.allowed_read_paths {
            push_ro_bind_if_exists(&mut args, path);
        }
        for path in &self.config.allowed_write_paths {
            push_bind_if_exists(&mut args, path);
        }

        // ChildNetworkPolicy::Block is fail-closed. Bubblewrap may reject
        // `--unshare-net` on restricted kernels; in that case the child does
        // not start rather than silently inheriting the host network.
        match self.config.child_network_policy {
            ChildNetworkPolicy::Allow => args.push("--share-net".to_string()),
            ChildNetworkPolicy::Block => args.push("--unshare-net".to_string()),
            ChildNetworkPolicy::Allowlist(_) => {
                // `wrap_child_command` rejects allowlists because this build
                // has no DNS-aware network filter to enforce them.
            }
        }

        args.extend([
            "--setenv".to_string(),
            "HOME".to_string(),
            "/sandbox-tmp".to_string(),
            "--setenv".to_string(),
            "PATH".to_string(),
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/root/.cargo/bin".to_string(),
            "--chdir".to_string(),
            cwd.display().to_string(),
        ]);
        args
    }

    #[cfg(not(target_os = "linux"))]
    fn generate_bwrap_args_for_cwd(&self, _cwd: &Path) -> Vec<String> {
        Vec::new()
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
        let ws = &self.config.workspace_root;
        if !ws.exists() {
            return Err(format!("Workspace root does not exist: {}", ws.display()));
        }

        // The application policy can still protect in-process file operations
        // when the host cannot provide a child namespace. Child execution
        // remains fail-closed; it is never silently downgraded to a raw spawn.
        let bwrap = match which::which("bwrap") {
            Ok(path) => path,
            Err(_) => {
                self.child_enforcement = ChildEnforcementState::unavailable(
                    "bubblewrap",
                    "bubblewrap (bwrap) is not installed",
                );
                return Ok(());
            }
        };

        if matches!(
            self.config.child_network_policy,
            ChildNetworkPolicy::Allowlist(_)
        ) {
            self.child_enforcement = ChildEnforcementState::unavailable(
                "bubblewrap",
                "Child network allowlists are not supported by this sandbox",
            );
            return Ok(());
        }

        let mut probe_args = vec![
            "--die-with-parent",
            "--unshare-user",
            "--unshare-pid",
            "--unshare-uts",
            "--unshare-ipc",
        ];
        probe_args.push(match self.config.child_network_policy {
            ChildNetworkPolicy::Allow => "--share-net",
            ChildNetworkPolicy::Block => "--unshare-net",
            ChildNetworkPolicy::Allowlist(_) => unreachable!(),
        });
        probe_args.extend(["--ro-bind", "/", "/", "--", "true"]);
        match Command::new(&bwrap).args(probe_args).output() {
            Ok(output) if output.status.success() => {
                self.child_enforcement = ChildEnforcementState::available("bubblewrap");
            }
            Ok(output) => {
                let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let reason = if detail.is_empty() {
                    format!(
                        "bubblewrap capability probe failed with exit status {}",
                        output.status
                    )
                } else {
                    format!("bubblewrap capability probe failed: {}", detail)
                };
                self.child_enforcement =
                    ChildEnforcementState::unavailable("bubblewrap", reason);
            }
            Err(error) => {
                self.child_enforcement = ChildEnforcementState::unavailable(
                    "bubblewrap",
                    format!("bubblewrap capability probe could not start: {}", error),
                );
            }
        }

        // Validate all paths exist
        for p in &self.config.allowed_read_paths {
            if !p.exists() {
                tracing::warn!("Sandbox: allowed read path does not exist: {}", p.display());
            }
        }

        if self.child_enforcement.available {
            tracing::info!(
                "Sandbox: bubblewrap child enforcement applied for workspace {}",
                ws.display()
            );
        } else if let Some(reason) = &self.child_enforcement.reason {
            tracing::warn!(
                "Sandbox: policy installed in degraded mode for workspace {}: {}",
                ws.display(),
                reason
            );
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn apply_seatbelt(&mut self) -> Result<(), String> {
        match which::which("sandbox-exec") {
            Ok(path) => {
                self.child_enforcement = ChildEnforcementState::available("sandbox-exec");
                tracing::info!(
                    "Sandbox: Seatbelt child enforcement available at {}",
                    path.display()
                );
            }
            Err(error) => {
                self.child_enforcement = ChildEnforcementState::unavailable(
                    "sandbox-exec",
                    format!("sandbox-exec is unavailable: {}", error),
                );
                tracing::warn!(
                    "Sandbox: policy installed in degraded mode; Seatbelt is unavailable"
                );
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn seatbelt_path_literal(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
}

#[cfg(not(target_os = "macos"))]
fn seatbelt_path_literal(path: &Path) -> String {
    path.to_string_lossy().to_string()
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
        .map(|state| state.applied && state.active && state.child_enforcement.available)
        .unwrap_or(false)
}

/// Get the active sandbox profile name.
pub fn active_profile() -> Option<String> {
    SANDBOX
        .get()
        .and_then(|lock| lock.read().ok())
        .map(|state| {
            if state.active {
                state.profile_name.clone()
            } else {
                "none".to_string()
            }
        })
}

/// Validate a path against the active sandbox. Returns Ok(()) if allowed.
pub fn validate_path(path: &Path, write: bool) -> Result<(), String> {
    match SANDBOX.get() {
        Some(lock) => {
            let state = lock.read().map_err(|e| e.to_string())?;
            if !state.active {
                return Err("Sandbox has no active workspace".to_string());
            }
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
        None => Err("Sandbox has not been installed for an active workspace".to_string()),
    }
}

/// Wrap a child command in the active OS-level workspace sandbox.
///
/// The no-state branch exists only for isolated unit helpers that exercise the
/// command runner without constructing a Tauri application. All public command
/// entry points validate the workspace and install the sandbox first.
pub fn wrap_child_command(
    program: &str,
    args: &[String],
    cwd: &Path,
) -> Result<ChildSandboxCommand, String> {
    #[cfg(test)]
    if SANDBOX.get().is_none() {
        // Inner command helpers are exercised without a Tauri application in
        // unit tests. Keep that harness seam explicit; production builds do
        // not have this fallback.
        return Ok(ChildSandboxCommand {
            program: program.to_string(),
            args: args.to_vec(),
        });
    }

    let Some(lock) = SANDBOX.get() else {
        return Err("Sandbox has not been installed for an active workspace".to_string());
    };

    let state = lock.read().map_err(|e| e.to_string())?;
    if !state.active || !state.applied {
        return Err("Sandbox has no active workspace".to_string());
    }
    if !state.child_enforcement.available {
        let reason = state
            .child_enforcement
            .reason
            .as_deref()
            .unwrap_or("child enforcement is unavailable");
        return Err(format!(
            "Workspace child sandbox is unavailable; refusing to run an unwrapped child: {}",
            reason
        ));
    }

    let root = &state.config.workspace_root;
    let cwd_str = cwd
        .to_str()
        .ok_or_else(|| "Sandbox cwd is not valid UTF-8".to_string())?;
    let canonical_cwd = crate::policy::require_workspace_scope(cwd_str, root)?;
    if !canonical_cwd.is_dir() {
        return Err("Sandbox cwd is not an existing directory".to_string());
    }

    #[cfg(target_os = "linux")]
    {
        let bwrap = which::which("bwrap")
            .map_err(|_| "Workspace sandbox requires bubblewrap (bwrap)".to_string())?;
        if matches!(
            state.config.child_network_policy,
            ChildNetworkPolicy::Allowlist(_)
        ) {
            return Err("Child network allowlists are not supported by this sandbox".to_string());
        }
        let manager = SandboxManager::with_config(state.config.clone());
        let mut wrapped = manager.generate_bwrap_args_for_cwd(&canonical_cwd);
        wrapped.push("--".to_string());
        wrapped.push(program.to_string());
        wrapped.extend(args.iter().cloned());
        return Ok(ChildSandboxCommand {
            program: bwrap.to_string_lossy().into_owned(),
            args: wrapped,
        });
    }

    #[cfg(target_os = "macos")]
    {
        let sandbox_exec = which::which("sandbox-exec")
            .map_err(|_| "Workspace sandbox requires sandbox-exec".to_string())?;
        let manager = SandboxManager::with_config(state.config.clone());
        let mut wrapped = vec![
            "-p".to_string(),
            manager.generate_seatbelt_profile(),
            program.to_string(),
        ];
        wrapped.extend(args.iter().cloned());
        return Ok(ChildSandboxCommand {
            program: sandbox_exec.to_string_lossy().into_owned(),
            args: wrapped,
        });
    }

    #[cfg(target_os = "windows")]
    {
        return Err("Windows child filesystem sandbox is not available in this build".to_string());
    }

    #[allow(unreachable_code)]
    Err("Child sandbox is not supported on this platform".to_string())
}

#[cfg(target_os = "linux")]
fn push_ro_bind_if_exists(args: &mut Vec<String>, path: &Path) {
    if path.exists() {
        push_ro_bind(args, path, path, false);
    }
}

#[cfg(target_os = "linux")]
fn push_bind_if_exists(args: &mut Vec<String>, path: &Path) {
    if path.exists() {
        push_ro_bind(args, path, path, true);
    }
}

#[cfg(target_os = "linux")]
fn push_ro_bind(args: &mut Vec<String>, source: &Path, target: &Path, writable: bool) {
    args.push(if writable { "--bind" } else { "--ro-bind" }.to_string());
    args.push(source.display().to_string());
    args.push(target.display().to_string());
}

#[cfg(target_os = "linux")]
fn ensure_parent_dirs(args: &mut Vec<String>, target: &Path) {
    let mut missing = Vec::new();
    let mut current = target.parent();
    while let Some(path) = current {
        if path == Path::new("/") {
            break;
        }
        missing.push(path.to_path_buf());
        current = path.parent();
    }
    for path in missing.into_iter().rev() {
        push_dir_once(args, &path);
    }
}

#[cfg(target_os = "linux")]
fn push_dir_once(args: &mut Vec<String>, path: &Path) {
    let path = path.display().to_string();
    let already_present = args
        .windows(2)
        .any(|window| window[0] == "--dir" && window[1] == path);
    if !already_present {
        args.push("--dir".to_string());
        args.push(path);
    }
}

// ── Tauri commands ──

#[tauri::command]
pub fn sandbox_status() -> serde_json::Value {
    let state = SANDBOX.get().and_then(|lock| lock.read().ok());
    let policy_active = state
        .as_ref()
        .map(|state| state.applied && state.active)
        .unwrap_or(false);
    let child_enforcement_available = state
        .as_ref()
        .map(|state| policy_active && state.child_enforcement.available)
        .unwrap_or(false);
    let child_enforcement_backend = state
        .as_ref()
        .map(|state| state.child_enforcement.backend.clone())
        .unwrap_or_else(|| "none".to_string());
    let child_enforcement_reason = state
        .as_ref()
        .and_then(|state| state.child_enforcement.reason.clone());
    serde_json::json!({
        "active": child_enforcement_available,
        "policy_active": policy_active,
        "degraded": policy_active && !child_enforcement_available,
        "child_enforcement": {
            "available": child_enforcement_available,
            "backend": child_enforcement_backend,
            "reason": child_enforcement_reason,
        },
        "profile": active_profile().unwrap_or_else(|| "none".to_string()),
    })
}

#[tauri::command]
pub fn sandbox_validate_path(path: String, write: bool) -> Result<(), String> {
    validate_path(Path::new(&path), write)
}

/// Disable application-level sandbox validation when the active workspace is closed.
#[tauri::command]
pub fn sandbox_clear() -> Result<(), String> {
    let Some(lock) = SANDBOX.get() else {
        return Ok(());
    };
    let mut state = lock.write().map_err(|e| e.to_string())?;
    state.active = false;
    state.applied = false;
    state.profile_name = "none".to_string();
    state.child_enforcement = ChildEnforcementState::unavailable(
        "none",
        "The sandbox is not installed for an active workspace",
    );
    Ok(())
}

#[tauri::command]
pub fn sandbox_apply(
    workspace_root: String,
    profile: String,
    allowed_read: Vec<String>,
    allowed_write: Vec<String>,
    network_enabled: bool,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<serde_json::Value, String> {
    // The sandbox pin must agree with the backend workspace pin. Otherwise a
    // renderer can replace the process-wide guard with an arbitrary directory.
    let pinned_root = workspace_state.require_workspace(&workspace_root)?;
    // Reconfigure the Rust-level workspace guard whenever the user switches
    // projects. `SandboxManager::install` atomically replaces this state, so
    // commands never retain the first workspace opened in the desktop process.
    // Canonicalize the root so `starts_with` checks in validate_path match the
    // canonicalized paths the file-op commands enforce. Without this a casing
    // difference (Linux/macOS) or a symlink/`..` in the picker path would
    // either bypass containment or fail-closed and deny all in-workspace ops.
    let ws = pinned_root;
    let profile_name = match profile.as_str() {
        "workspace" => ProfileName::Workspace,
        "devbox" => ProfileName::Devbox,
        "off" => ProfileName::Off,
        other => ProfileName::Custom(other.to_string()),
    };

    let policy = crate::policy::Policy::new(&ws)?;
    let mut mgr = SandboxManager::new(profile_name, &ws);
    // `network_enabled` is the explicit product setting for child tools too:
    // local installs and configured MCP/LSP helpers need the same network
    // choice as the active workspace. When it is false, child wrapping stays
    // fail-closed rather than silently retaining the host network namespace.
    mgr.config.child_network_policy = if network_enabled {
        ChildNetworkPolicy::Allow
    } else {
        ChildNetworkPolicy::Block
    };
    for p in allowed_read {
        let canonical = policy.require_scope(&p)?;
        mgr.allow_read(canonical);
    }
    for p in allowed_write {
        let canonical = policy.require_scope(&p)?;
        mgr.allow_write(canonical);
    }
    if network_enabled {
        mgr.enable_network(vec![]);
    }

    mgr.apply()?;

    let seatbelt = mgr.generate_seatbelt_profile();
    let bwrap = mgr.generate_bwrap_args();
    let policy_active = mgr.config.profile != ProfileName::Off;
    let child_enforcement_available = mgr.child_enforcement.available;
    let child_enforcement_backend = mgr.child_enforcement.backend.clone();
    let child_enforcement_reason = mgr.child_enforcement.reason.clone();

    mgr.install()?;

    Ok(serde_json::json!({
        "applied": true,
        "active": policy_active && child_enforcement_available,
        "policy_active": policy_active,
        "degraded": policy_active && !child_enforcement_available,
        "child_enforcement": {
            "available": child_enforcement_available,
            "backend": child_enforcement_backend,
            "reason": child_enforcement_reason,
        },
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
    #[cfg(unix)] // uses POSIX paths; Windows drive-letter semantics differ
    fn test_fs_access_workspace() {
        let ws = PathBuf::from("/home/user/project");
        let mut mgr = SandboxManager::new(ProfileName::Workspace, &ws);

        assert!(mgr.check_fs_access(Path::new("/home/user/project/src/main.rs"), false));
        assert!(mgr.check_fs_access(Path::new("/home/user/project/src/main.rs"), true));
        assert!(!mgr.check_fs_access(Path::new("/etc/passwd"), true));
        assert!(!mgr.check_fs_access(Path::new("/home/user/other/file.rs"), false));
    }

    #[test]
    #[cfg(unix)] // uses POSIX paths; Windows drive-letter semantics differ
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
    #[cfg(target_os = "linux")] // bubblewrap is Linux-only
    fn test_bwrap_args_generation() {
        let ws = PathBuf::from("/home/user/project");
        let mgr = SandboxManager::new(ProfileName::Workspace, &ws);
        let args = mgr.generate_bwrap_args();

        assert!(args.contains(&"--unshare-user".to_string()));
        assert!(args.contains(&"--die-with-parent".to_string()));
        assert!(args.contains(&"--tmpfs".to_string()));
        assert!(args.contains(&"/sandbox-tmp".to_string()));
        assert!(!args.contains(&"--share-net".to_string()));
    }

    #[test]
    fn disabled_profile_never_reports_child_enforcement() {
        let mut mgr = SandboxManager::new(ProfileName::Off, Path::new("/workspace"));
        mgr.apply().expect("disabled sandbox is an explicit policy choice");
        assert!(!mgr.child_enforcement.available);
        assert_eq!(mgr.child_enforcement.backend, "disabled");
    }
}
