//! Global skills browser commands.
//!
//! These let the frontend list the user's GLOBALLY installed OpenLLM skills
//! (typically `%APPDATA%/openllm/skills` on Windows,
//! `~/Library/Application Support/openllm/skills` on macOS, or
//! `~/.local/share/openllm/skills` on Linux) and copy a chosen skill into
//! the current project's `.openllm/skills/<name>` directory so the agent
//! loader (see `skills.ts` / `SkillsPanel.tsx`) picks it up.
//!
//! Every path operation is guarded to the global skills root so a malicious
//! skill name cannot escape the directory.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Description of a single globally-installed skill.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalSkill {
    /// Skill id (the skill directory name).
    pub id: String,
    /// Human name parsed from the SKILL.md frontmatter, or the id.
    pub name: String,
    /// Description parsed from the SKILL.md frontmatter.
    pub description: String,
    /// Category directory the skill lives under (top-level skills use "").
    pub category: String,
}

/// Resolve the global OpenLLM skills root, e.g. `%APPDATA%/openllm/skills`.
fn global_skills_root() -> PathBuf {
    let base = dirs::data_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("openllm").join("skills")
}

/// Parse the `name`/`description` fields out of a SKILL.md frontmatter block.
fn parse_skill_frontmatter(content: &str) -> (Option<String>, Option<String>) {
    // Find the `---` delimited block at the top of the file.
    let start = match content.find("---\n") {
        Some(i) => i + 4,
        None => return (None, None),
    };
    let rest = &content[start..];
    let end = match rest.find("\n---") {
        Some(i) => i,
        None => return (None, None),
    };
    let block = &rest[..end];
    let mut name: Option<String> = None;
    let mut description: Option<String> = None;
    for line in block.lines() {
        let line = line.trim();
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let value = v.trim().trim_matches('"').trim_matches('\'').to_string();
            if key == "name" && name.is_none() {
                name = Some(value);
            } else if key == "description" && description.is_none() {
                description = Some(value);
            }
        }
    }
    (name, description)
}

/// Resolve the skill definition file inside a skill directory.
///
/// Accepts `SKILL.md`, `skill.md`, and `*.SKILL.md` / `*.skill.md` so skills
/// authored for Claude/Hermes/generic layouts import and list correctly.
fn skill_definition_file(dir: &Path) -> Option<PathBuf> {
    for candidate in ["SKILL.md", "skill.md"] {
        let p = dir.join(candidate);
        if p.is_file() {
            return Some(p);
        }
    }
    // `*.SKILL.md` / `*.skill.md` fallback (e.g. `react.SKILL.md`).
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(".skill.md") && entry.path().is_file() {
                return Some(entry.path());
            }
        }
    }
    None
}

/// Read the skill definition file inside a skill directory and extract name/description.
fn skill_meta(skill_dir: &Path) -> (String, String) {
    let id = skill_dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let Some(skill_md) = skill_definition_file(skill_dir) else {
        return (id.clone(), String::new());
    };
    if let Ok(content) = std::fs::read_to_string(skill_md) {
        let (name, desc) = parse_skill_frontmatter(&content);
        return (name.unwrap_or(id.clone()), desc.unwrap_or_default());
    }
    (id, String::new())
}

/// Is `candidate` a skill directory (contains a skill definition file)?
fn is_skill_dir(dir: &Path) -> bool {
    skill_definition_file(dir).is_some()
}

/// List all globally-installed skills (recursing one level under category dirs).
#[tauri::command]
pub fn list_global_skills() -> Result<Vec<GlobalSkill>, String> {
    let root = global_skills_root();
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut skills: Vec<GlobalSkill> = Vec::new();

    let entries = std::fs::read_dir(&root)
        .map_err(|e| format!("Failed to read global skills dir: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if is_skill_dir(&path) {
            let (skill_name, desc) = skill_meta(&path);
            skills.push(GlobalSkill {
                id: name.clone(),
                name: skill_name,
                description: desc,
                category: String::new(),
            });
        } else {
            // Treat as a category directory containing skill subdirs.
            let sub = std::fs::read_dir(&path).map_err(|e| format!("Failed to read {name}: {e}"))?;
            for s in sub.flatten() {
                let sp = s.path();
                if sp.is_dir() && is_skill_dir(&sp) {
                    let (skill_name, desc) = skill_meta(&sp);
                    let sub_name = s.file_name().to_string_lossy().to_string();
                    skills.push(GlobalSkill {
                        id: format!("{name}/{sub_name}"),
                        name: skill_name,
                        description: desc,
                        category: name.clone(),
                    });
                }
            }
        }
    }

    skills.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(skills)
}

/// Resolve a global skill id (which may be `category/skill`) to an absolute path,
/// guarding against traversal outside the global skills root.
fn resolve_global_skill_dir(id: &str) -> Result<PathBuf, String> {
    let root = global_skills_root();
    let cleaned = id.trim_matches('/').replace("\\", "/");
    // Reject any component that looks like traversal.
    for part in cleaned.split('/') {
        if part == ".." || part.is_empty() {
            return Err(format!("Invalid skill id: {id}"));
        }
    }
    let candidate = root.join(&cleaned);
    let candidate = candidate
        .canonicalize()
        .map_err(|_| format!("Skill not found: {id}"))?;
    if !candidate.starts_with(root.canonicalize().unwrap_or(root.clone())) {
        return Err(format!("Skill not found: {id}"));
    }
    if !is_skill_dir(&candidate) {
        return Err(format!("Not a skill directory: {id}"));
    }
    Ok(candidate)
}

/// Copy a global skill (its SKILL.md and any sibling .md files) into the
/// project's `.openllm/skills/<name>` directory. Returns the destination path.
#[tauri::command]
pub fn add_global_skill_to_project(
    skill_id: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<String, String> {
    if workspace_root.trim().is_empty() {
        return Err("No workspace open".to_string());
    }
    let root = workspace_state.require_workspace(&workspace_root)?;
    let policy = crate::policy::Policy::new(&root)?;
    let src = resolve_global_skill_dir(&skill_id)?;

    // Destination: <workspace>/.openllm/skills/<name>
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .ok_or_else(|| "Invalid skill name".to_string())?;
    let requested_dest = root
        .join(".openllm")
        .join("skills")
        .join(&name);
    // Validate the complete destination before creating anything. This rejects
    // an existing or dangling symlink in .openllm/skills and prevents a skill
    // name or replaced ancestor from redirecting writes outside the project.
    let dest = policy.require_scope(&requested_dest.to_string_lossy())?;
    crate::sandbox::validate_path(&dest, true)?;

    std::fs::create_dir_all(&dest)
        .map_err(|e| format!("Failed to create skill dir: {e}"))?;

    let mut copied = 0;
    let entries =
        std::fs::read_dir(&src).map_err(|e| format!("Failed to read skill source: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to inspect skill entry: {e}"))?;
        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        // Copy documentation + skill definition files; skip internal/curator files.
        if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("txt") {
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') {
                continue;
            }
            let destination_file = policy.require_scope(
                &dest
                    .join(&file_name)
                    .to_string_lossy(),
            )?;
            crate::sandbox::validate_path(&destination_file, true)?;
            let content =
                std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {file_name}: {e}"))?;
            std::fs::write(destination_file, content)
                .map_err(|e| format!("Failed to write {file_name}: {e}"))?;
            copied += 1;
        }
    }

    if copied == 0 {
        return Err("Skill contained no copyable files".to_string());
    }

    let dest_str = dest.to_string_lossy().to_string();
    Ok(dest_str)
}

/// Recursively copy a directory tree, failing on IO errors (non-destructive:
/// never deletes in the destination). Used by both import and migrate.
fn copy_dir_all(src: &Path, dest: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dest)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let target = dest.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("Refusing to copy symlink: {}", path.display()),
            ));
        }
        if file_type.is_dir() {
            copy_dir_all(&path, &target)?;
        } else {
            std::fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

/// Create a new skill in the global OpenLLM skills root.
/// Writes `SKILL.md` under `<data_dir>/openllm/skills/<id>/`.
/// Returns the skill id on success.
#[tauri::command]
pub fn create_global_skill(
    skill_id: String,
    name: String,
    description: String,
    content: Option<String>,
) -> Result<String, String> {
    let id = skill_id
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    if id.is_empty() || id.contains("..") || id.contains('/') || id.contains('\\') {
        return Err("Invalid skill id (use letters, numbers, hyphens)".to_string());
    }
    let root = global_skills_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("Failed to create skills root: {e}"))?;
    let dest = root.join(&id);
    if dest.exists() {
        return Err(format!("Skill '{id}' already exists in global skills"));
    }
    std::fs::create_dir_all(&dest).map_err(|e| format!("Failed to create skill dir: {e}"))?;

    let safe_name = if name.trim().is_empty() {
        id.clone()
    } else {
        name.trim().to_string()
    };
    let safe_desc = if description.trim().is_empty() {
        "Describe what this skill teaches the agent.".to_string()
    } else {
        description.trim().to_string()
    };
    let body = content.unwrap_or_else(|| {
        format!(
            "---\nname: {safe_name}\ndescription: {safe_desc}\n---\n\n# {safe_name}\n\n{safe_desc}\n\nAdd the conventions, examples, and guidance the agent should follow when this skill is active.\n"
        )
    });
    std::fs::write(dest.join("SKILL.md"), body)
        .map_err(|e| format!("Failed to write SKILL.md: {e}"))?;
    Ok(id)
}

/// Read a global skill's SKILL.md body (full markdown including frontmatter).
#[tauri::command]
pub fn read_global_skill(skill_id: String) -> Result<String, String> {
    let dir = resolve_global_skill_dir(&skill_id)?;
    let path = dir.join("SKILL.md");
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read skill: {e}"))
}

/// Absolute path to the global skills root (for UI display).
#[tauri::command]
pub fn global_skills_dir() -> Result<String, String> {
    Ok(global_skills_root().to_string_lossy().to_string())
}

/// S1 #12: One-shot non-destructive migration of legacy `~/.kimchi/skills`
/// into the global OpenLLM skills root. Idempotent — existing destination
/// skill dirs are left untouched. Returns the count of skills migrated.
#[tauri::command]
pub fn migrate_legacy_skills() -> Result<usize, String> {
    let legacy = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".kimchi")
        .join("skills");
    if !legacy.is_dir() {
        return Ok(0);
    }
    let root = global_skills_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("Failed to create skills root: {e}"))?;

    let mut migrated = 0usize;
    for entry in std::fs::read_dir(&legacy).map_err(|e| format!("Failed to read legacy skills: {e}"))? {
        let entry = entry.map_err(|e| format!("Read error: {e}"))?;
        let path = entry.path();
        if !path.is_dir() || !is_skill_dir(&path) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let dest = root.join(&name);
        if dest.exists() {
            continue; // non-destructive: don't clobber
        }
        copy_dir_all(&path, &dest).map_err(|e| format!("Failed to migrate '{name}': {e}"))?;
        migrated += 1;
    }
    Ok(migrated)
}

/// S1 #11: Import a skill folder (from Claude/Hermes/generic sources) into the
/// global OpenLLM skills root. The source must contain a SKILL.md. Returns the
/// installed global skill id.
#[tauri::command]
pub fn import_skill_from_path(source_path: String) -> Result<String, String> {
    let src = PathBuf::from(&source_path);
    if !src.is_dir() {
        return Err(format!("Not a directory: {source_path}"));
    }
    if !is_skill_dir(&src) {
        return Err(format!("No SKILL.md found in: {source_path}"));
    }
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .ok_or_else(|| "Invalid skill name".to_string())?;
    let root = global_skills_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("Failed to create skills root: {e}"))?;
    let dest = root.join(&name);
    if dest.exists() {
        return Err(format!("Skill '{name}' already exists in OpenLLM skills"));
    }
    copy_dir_all(&src, &dest).map_err(|e| format!("Failed to import '{name}': {e}"))?;
    Ok(name)
}

/// Maximum directory depth walked by `import_skills_from_path_inner`.
const MAX_IMPORT_DEPTH: usize = 4;

/// Directories never descended into during bulk import.
const IMPORT_SKIP_DIRS: [&str; 5] = ["node_modules", ".git", "dist", "build", "target"];

/// Import every skill folder under `source_path` into `root`.
///
/// `source_path` may be a single skill folder (imported as-is) or a parent
/// folder containing several skill subfolders (each is imported). Any directory
/// containing a skill definition file (`SKILL.md`, `skill.md`, `*.SKILL.md`) is
/// imported. Existing skill names are reported as errors rather than clobbered.
///
/// Returns the list of installed skill ids. Fails only when nothing could be
/// imported (and gives the reasons).
#[tauri::command]
pub fn import_skills_from_path(source_path: String) -> Result<Vec<String>, String> {
    let src = PathBuf::from(&source_path);
    if !src.is_dir() {
        return Err(format!("Not a directory: {source_path}"));
    }
    let root = global_skills_root();
    import_skills_from_path_inner(&src, &root)
}

/// Testable core of `import_skills_from_path` — root is a parameter so tests
/// can point it at a temp dir instead of the real global skills root.
fn import_skills_from_path_inner(src: &Path, root: &Path) -> Result<Vec<String>, String> {
    std::fs::create_dir_all(root).map_err(|e| format!("Failed to create skills root: {e}"))?;

    let mut imported: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();

    fn walk(
        dir: &Path,
        depth: usize,
        root: &Path,
        imported: &mut Vec<String>,
        errors: &mut Vec<String>,
    ) {
        if depth > MAX_IMPORT_DEPTH {
            return;
        }
        // A directory that is itself a skill imports as one unit (no descent).
        if depth > 0 && is_skill_dir(dir) {
            let Some(name) = dir.file_name().map(|s| s.to_string_lossy().to_string()) else {
                return;
            };
            let dest = root.join(&name);
            if dest.exists() {
                errors.push(format!("{name}: already exists in OpenLLM skills"));
            } else {
                match copy_dir_all(dir, &dest) {
                    Ok(()) => imported.push(name),
                    Err(e) => errors.push(format!("{name}: {e}")),
                }
            }
            return;
        }

        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().map(|s| s.to_string_lossy().to_lowercase()) else {
                continue;
            };
            if IMPORT_SKIP_DIRS.contains(&name.as_str()) || name.starts_with('.') {
                continue;
            }
            walk(&path, depth + 1, root, imported, errors);
        }
    }

    walk(src, 0, root, &mut imported, &mut errors);

    if imported.is_empty() {
        if errors.is_empty() {
            Err(format!(
                "No skills found under: {}",
                src.to_string_lossy()
            ))
        } else {
            Err(errors.join("; "))
        }
    } else {
        Ok(imported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn bulk_import_imports_every_skill_subfolder() {
        let src = tempdir().unwrap();
        for name in ["alpha", "beta", "nested/gamma"] {
            let dir = src.path().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("SKILL.md"),
                format!("---\nname: {name}\ndescription: d\n---\n"),
            )
            .unwrap();
        }
        // Non-skill files at the root must be ignored, not treated as skills.
        std::fs::write(src.path().join("README.md"), "hello").unwrap();
        // node_modules must never be descended into.
        let nm = src.path().join("node_modules").join("ignored");
        std::fs::create_dir_all(&nm).unwrap();
        std::fs::write(nm.join("SKILL.md"), "---\nname: Ignored\n---\n").unwrap();

        let dest = tempdir().unwrap();
        let imported = import_skills_from_path_inner(src.path(), dest.path()).unwrap();
        let mut sorted = imported.clone();
        sorted.sort();
        assert_eq!(sorted, vec!["alpha", "beta", "gamma"]);
        for name in ["alpha", "beta", "gamma"] {
            assert!(dest.path().join(name).join("SKILL.md").is_file());
        }
    }

    #[test]
    fn bulk_import_accepts_lowercase_skill_md() {
        let src = tempdir().unwrap();
        let dir = src.path().join("lowercase-skill");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("skill.md"), "---\nname: Lower\ndescription: d\n---\n").unwrap();

        let dest = tempdir().unwrap();
        let imported = import_skills_from_path_inner(src.path(), dest.path()).unwrap();
        assert_eq!(imported, vec!["lowercase-skill"]);
        assert!(dest.path().join("lowercase-skill").join("skill.md").is_file());
    }

    #[test]
    fn single_skill_folder_imports_itself() {
        let src = tempdir().unwrap();
        let dir = src.path().join("solo");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), "---\nname: Solo\ndescription: d\n---\n").unwrap();

        let dest = tempdir().unwrap();
        let imported = import_skills_from_path_inner(src.path(), dest.path()).unwrap();
        assert_eq!(imported, vec!["solo"]);
        assert!(dest.path().join("solo").join("SKILL.md").is_file());
    }
}
