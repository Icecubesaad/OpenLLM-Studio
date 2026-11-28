fn main() {
    // Build provenance for the Compliance Passport. These are real values from
    // the build environment; when a value cannot be obtained we emit nothing,
    // and the passport reports the corresponding field as null (never a guess).
    if let Some(sha) = git_commit_sha() {
        println!("cargo:rustc-env=OPENLLM_GIT_SHA={sha}");
    }
    if let Some(version) = rustc_version() {
        println!("cargo:rustc-env=OPENLLM_RUSTC_VERSION={version}");
    }
    tauri_build::build()
}

fn git_commit_sha() -> Option<String> {
    let output = std::process::Command::new("git")
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let sha = String::from_utf8(output.stdout).ok()?.trim().to_string();
    if sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Some(sha)
    } else {
        None
    }
}

fn rustc_version() -> Option<String> {
    let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".to_string());
    let output = std::process::Command::new(rustc)
        .arg("--version")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8(output.stdout).ok()?;
    let line = version.lines().next()?.trim();
    if line.is_empty() || line.contains('\n') || line.contains('\r') {
        return None;
    }
    Some(line.to_string())
}
