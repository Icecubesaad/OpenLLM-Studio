// Regression harness: a corrupt manifest.json must NOT wipe the model list.
// Bug: list_installed_models() propagated serde parse errors with `?`, so one
// bad manifest made list_models() return Err for ALL models and the chat
// picker went silently empty (frontend swallows the error).
//
// Run: cargo run --example corrupt_manifest_regression
use openllm_studio_lib::model_store::{list_installed_models, write_manifest, LocalModelManifest, ensure_model_dir};
use std::path::PathBuf;

fn check(name: &str, cond: bool) {
    println!("{} {}", if cond { "PASS" } else { "FAIL" }, name);
    if !cond {
        std::process::exit(1);
    }
}

#[allow(dead_code)]
fn manifest_unused(_m: &LocalModelManifest) {}

fn main() {
    let root = PathBuf::from(std::env::temp_dir().join(format!("olm-regress-{}", std::process::id())));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();

    // Model A: healthy manifest
    let dir_a = ensure_model_dir(&root, "model-a").unwrap();
    let manifest = LocalModelManifest {
        name: "model-a".to_string(),
        file_name: "model-a.gguf".to_string(),
        file_path: dir_a.join("model-a.gguf").to_string_lossy().to_string(),
        size: 100,
        modified_at: chrono::Utc::now().to_rfc3339(),
        source_repo: None,
        source_filename: None,
    };
    write_manifest(&dir_a, &manifest).unwrap();
    let _ = &manifest; // keep struct alive for field checks

    // Model B: CORRUPT manifest (the bug trigger)
    let dir_b = ensure_model_dir(&root, "model-b").unwrap();
    std::fs::write(dir_b.join("model.manifest.json"), b"{ not valid json !!!").unwrap();

    // Model C: healthy manifest
    let dir_c = ensure_model_dir(&root, "model-c").unwrap();
    let mc = LocalModelManifest {
        name: "model-c".to_string(),
        file_name: "model-c.gguf".to_string(),
        file_path: dir_c.join("model-c.gguf").to_string_lossy().to_string(),
        size: 300,
        modified_at: chrono::Utc::now().to_rfc3339(),
        source_repo: None,
        source_filename: None,
    };
    write_manifest(&dir_c, &mc).unwrap();

    // THE assertion: must succeed and return BOTH healthy models.
    let result = list_installed_models(&root);
    match result {
        Ok(models) => {
            check("list succeeds despite corrupt manifest", true);
            check(
                "both healthy models returned",
                models.iter().any(|m| m.name == "model-a") && models.iter().any(|m| m.name == "model-c"),
            );
            check("corrupt model excluded", !models.iter().any(|m| m.name == "model-b"));
            check("exactly 2 models", models.len() == 2);
        }
        Err(e) => {
            check(&format!("list FAILED with: {} (this is the bug)", e), false);
        }
    }

    // Empty-root case still fine
    let empty = root.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    let r2 = list_installed_models(&empty);
    check("empty root returns Ok(vec![])", matches!(r2, Ok(ref v) if v.is_empty()));

    let _ = std::fs::remove_dir_all(&root);
    println!("ALL CHECKS PASSED");
}
