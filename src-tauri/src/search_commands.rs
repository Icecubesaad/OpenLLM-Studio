// Glob / grep / test-runner commands for v0.2 §1.6 + A1.
// Respect .gitignore by default via the `ignore` crate; skip node_modules,
// target, dist, build, .git, hidden files unconditionally.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use ignore::WalkBuilder;
use globset::{Glob, GlobSetBuilder};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", ".git", ".next",
    "__pycache__", "venv", ".venv", ".cache", ".turbo", ".parcel-cache",
];

/// Dot-directories that must remain searchable (skills, rules, agent config).
/// Without this, `name.starts_with('.')` would skip `.openllm/skills` and the
/// agent would never load project skills.
const ALLOWED_DOT_DIRS: &[&str] = &[".openllm", ".kimchi", ".claude", ".cursor", ".hermes"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobMatch {
    pub path: String,
    pub size: u64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrepMatch {
    pub path: String,
    pub line_number: usize,
    pub line_content: String,
}

fn validate_root(workspace_root: &str) -> Result<PathBuf, String> {
    PathBuf::from(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))
}

fn should_skip_dir(name: &str) -> bool {
    if ALLOWED_DOT_DIRS.iter().any(|d| *d == name) {
        return false;
    }
    SKIP_DIRS.iter().any(|d| *d == name) || name.starts_with('.')
}

fn relative_to_root(p: &Path, root: &Path) -> String {
    p.strip_prefix(root)
        .ok()
        .map(|r| r.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|| p.to_string_lossy().to_string())
}

/// Glob-based file search. `pattern` is one or more comma-separated glob
/// patterns (e.g. "src/**/*.ts,*.md"). Returns up to `limit` matches.
#[tauri::command]
pub async fn glob_search(
    workspace_root: String,
    pattern: String,
    limit: Option<usize>,
) -> Result<Vec<GlobMatch>, String> {
    let root = validate_root(&workspace_root)?;
    let limit = limit.unwrap_or(200).min(2000);

    let mut builder = GlobSetBuilder::new();
    for raw in pattern.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let glob = Glob::new(raw).map_err(|e| format!("Invalid glob '{}': {}", raw, e))?;
        builder.add(glob);
    }
    let set = builder.build().map_err(|e| format!("Glob build error: {}", e))?;

    let mut results = Vec::new();
    // hidden(false): we apply our own skip list so `.openllm` (skills/rules)
    // remains visible. The ignore crate's default skips all dot-dirs.
    let walker = WalkBuilder::new(&root)
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !should_skip_dir(&name)
        })
        .build();

    for entry in walker.flatten() {
        if results.len() >= limit { break; }
        let path = entry.path();
        let rel = relative_to_root(path, &root);
        if rel.is_empty() { continue; }
        if !set.is_match(&rel) { continue; }
        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        results.push(GlobMatch {
            path: rel,
            size: metadata.len(),
            is_dir: metadata.is_dir(),
        });
    }

    Ok(results)
}

/// Regex content search across workspace files. Returns matching lines with
/// path + line number. `file_pattern` (optional) is a glob filter.
#[tauri::command]
pub async fn grep_search(
    workspace_root: String,
    pattern: String,
    file_pattern: Option<String>,
    case_insensitive: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<GrepMatch>, String> {
    let root = validate_root(&workspace_root)?;
    let limit = limit.unwrap_or(200).min(2000);

    let mut regex_builder = regex::RegexBuilder::new(&pattern);
    regex_builder.case_insensitive(case_insensitive.unwrap_or(false));
    let re = regex_builder.build().map_err(|e| format!("Invalid regex: {}", e))?;

    let file_set = match &file_pattern {
        Some(fp) if !fp.trim().is_empty() => {
            let mut b = GlobSetBuilder::new();
            for raw in fp.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
                let g = Glob::new(raw).map_err(|e| format!("Invalid file glob '{}': {}", raw, e))?;
                b.add(g);
            }
            Some(b.build().map_err(|e| format!("Glob build error: {}", e))?)
        }
        _ => None,
    };

    let mut results = Vec::new();
    let walker = WalkBuilder::new(&root)
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !should_skip_dir(&name)
        })
        .build();

    'outer: for entry in walker.flatten() {
        if results.len() >= limit { break; }
        let path = entry.path();
        if !path.is_file() { continue; }
        let rel = relative_to_root(path, &root);
        if let Some(set) = &file_set {
            if !set.is_match(&rel) { continue; }
        }
        // Skip files larger than 1 MB to keep grep fast.
        if entry.metadata().map(|m| m.len() > 1024 * 1024).unwrap_or(false) {
            continue;
        }
        let content = match std::fs::read_to_string(path) {
            Ok(c) => c,
            Err(_) => continue, // binary or unreadable
        };
        for (idx, line) in content.lines().enumerate() {
            if re.is_match(line) {
                results.push(GrepMatch {
                    path: rel.clone(),
                    line_number: idx + 1,
                    line_content: if line.len() > 500 { format!("{}...", &line[..500]) } else { line.to_string() },
                });
                if results.len() >= limit { break 'outer; }
            }
        }
    }

    Ok(results)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestRunResult {
    pub command: String,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub detected_framework: String,
}

fn detect_test_command(root: &Path) -> Option<(String, String)> {
    // Returns (command_string, framework_label).
    if root.join("package.json").exists() {
        if let Ok(content) = std::fs::read_to_string(root.join("package.json")) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(scripts) = v.get("scripts").and_then(|s| s.as_object()) {
                    if scripts.contains_key("test") {
                        return Some(("npm test --silent".to_string(), "npm".to_string()));
                    }
                }
            }
        }
    }
    if root.join("Cargo.toml").exists() {
        return Some(("cargo test --quiet".to_string(), "cargo".to_string()));
    }
    if root.join("pytest.ini").exists()
        || root.join("pyproject.toml").exists()
        || root.join("setup.py").exists()
    {
        return Some(("pytest -q".to_string(), "pytest".to_string()));
    }
    if root.join("go.mod").exists() {
        return Some(("go test ./...".to_string(), "go".to_string()));
    }
    if root.join("tsconfig.json").exists() {
        return Some(("npx tsc --noEmit".to_string(), "tsc".to_string()));
    }
    None
}

/// Run the project's tests / type-check. Auto-detects the framework. 60s hard
/// timeout. Used by the new `run_tests` agent tool (Phase 3 §A1).
#[tauri::command]
pub async fn run_tests(
    workspace_root: String,
    timeout_secs: Option<u64>,
) -> Result<TestRunResult, String> {
    let root = validate_root(&workspace_root)?;
    let (command, framework) = detect_test_command(&root)
        .ok_or_else(|| "No test framework detected (looked for package.json#test, Cargo.toml, pytest.ini, go.mod, tsconfig.json).".to_string())?;

    let timeout = Duration::from_secs(timeout_secs.unwrap_or(120).min(300));

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", &command]);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new("sh");
        c.args(["-c", &command]);
        c
    };
    cmd.current_dir(&root);
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("Failed to run tests: {}", e))?;
    let stdout = child.stdout.take().ok_or_else(|| "Failed to capture stdout".to_string())?;
    let stderr = child.stderr.take().ok_or_else(|| "Failed to capture stderr".to_string())?;

    let stdout_handle = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut reader = tokio::io::BufReader::new(stdout);
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk).await {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => break,
            }
        }
        buf
    });

    let stderr_handle = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut reader = tokio::io::BufReader::new(stderr);
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk).await {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => break,
            }
        }
        buf
    });

    let status = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return Err(format!("Failed to run tests: {}", e)),
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            let stdout_bytes = stdout_handle.await.unwrap_or_default();
            let stderr_bytes = stderr_handle.await.unwrap_or_default();
            let mut stderr_text = String::from_utf8_lossy(&stderr_bytes).to_string();
            let timeout_msg = format!("Test run timed out after {}s.", timeout.as_secs());
            if !stderr_text.is_empty() {
                stderr_text.push('\n');
            }
            stderr_text.push_str(&timeout_msg);
            return Ok(TestRunResult {
                command,
                exit_code: -1,
                stdout: String::from_utf8_lossy(&stdout_bytes).to_string(),
                stderr: stderr_text,
                timed_out: true,
                detected_framework: framework,
            });
        }
    };

    let stdout_bytes = stdout_handle.await.unwrap_or_default();
    let stderr_bytes = stderr_handle.await.unwrap_or_default();

    Ok(TestRunResult {
        command,
        exit_code: status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&stdout_bytes).to_string(),
        stderr: String::from_utf8_lossy(&stderr_bytes).to_string(),
        timed_out: false,
        detected_framework: framework,
    })
}
