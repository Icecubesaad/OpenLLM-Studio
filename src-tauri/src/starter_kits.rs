//! Vertical starter kits (A5): packaged, reviewable workflows that drop a
//! declarative manifest into a workspace's `.openllm/` directory.
//!
//! A kit is data, not an installer: it never downloads models, starts servers,
//! or mutates anything beyond `.openllm/starter-kit.json`. Applying a kit is
//! explicit, attributed to an actor, and refuses to overwrite an existing
//! manifest unless `force` is passed. Compliance controls are phrased as
//! controls to *evidence*, never as certification claims.
//!
//! The kit catalogue and file-writing logic are self-contained and unit tested
//! in place; only the governance-aware apply path (`apply_kit_with_db`, used by
//! the Tauri command) depends on `crate::team_host::rbac`.
//!
//! Model ids are curated local-GGUF filenames; MCP server ids are real ids
//! from `src/data/mcpMarketplace.json` (asserted by the unit tests), so every
//! kit is directly actionable rather than an empty manifest.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const MANIFEST_DIR: &str = ".openllm";
const MANIFEST_FILE: &str = "starter-kit.json";
const MAX_ACTOR_LEN: usize = 128;

/// A packaged vertical workflow: models, MCP servers, a policy document and the
/// controls the deployment is expected to produce evidence for.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct StarterKit {
    pub id: String,
    pub name: String,
    pub vertical: String,
    pub description: String,
    pub models: Vec<String>,
    pub mcp_servers: Vec<String>,
    /// Free-form policy fragment; copied verbatim into the manifest.
    pub policy: serde_json::Value,
    pub compliance_controls: Vec<String>,
}

/// Result returned after a kit is applied.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct KitApplyResult {
    pub kit_id: String,
    pub workspace: String,
    pub path: String,
    pub applied_by: String,
    pub applied_at: String,
    pub checklist: Vec<String>,
    /// `false` when an existing manifest was replaced with `force`.
    pub created: bool,
}

fn json_array(items: &[&str]) -> serde_json::Value {
    serde_json::Value::Array(
        items
            .iter()
            .map(|s| serde_json::Value::String((*s).to_string()))
            .collect(),
    )
}

fn json_object(pairs: &[(&str, serde_json::Value)]) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (key, value) in pairs {
        map.insert((*key).to_string(), value.clone());
    }
    serde_json::Value::Object(map)
}

/// The four shipped kits. Kept as a function (not a static) so callers cannot
/// mutate the shared definitions.
pub fn list_kits() -> Vec<StarterKit> {
    vec![
        StarterKit {
            id: "healthcare-clinical-documentation".to_string(),
            name: "Clinical documentation".to_string(),
            vertical: "Healthcare".to_string(),
            description: "Draft and code clinical notes from local transcripts. Keep PHI on the device and evidence every model and tool invocation."
                .to_string(),
            models: vec![
                "Llama-3.1-8B-Instruct-Q4_K_M.gguf".to_string(),
                "Qwen2.5-7B-Instruct-Q4_K_M.gguf".to_string(),
            ],
            mcp_servers: vec![
                "filesystem".to_string(),
                "sqlite".to_string(),
            ],
            policy: json_object(&[
                ("data_classification", serde_json::Value::String("phi".to_string())),
                ("force_local_only", serde_json::Value::Bool(true)),
                ("allowed_models", json_array(&[
                    "Llama-3.1-8B-Instruct-Q4_K_M.gguf",
                    "Qwen2.5-7B-Instruct-Q4_K_M.gguf",
                ])),
                ("blocked_cloud_providers", json_array(&["*"])),
                ("require_signed_receipts", serde_json::Value::Bool(true)),
            ]),
            compliance_controls: vec![
                "BAA executed with any provider that touches PHI".to_string(),
                "HIPAA Security Rule risk analysis documented (45 CFR 164.308(a)(1)(ii)(A))".to_string(),
                "Audit logging enabled for every note generation and export".to_string(),
                "Minimum-necessary access enforced via local RBAC".to_string(),
                "Model hashes verified before load".to_string(),
            ],
        },
        StarterKit {
            id: "legal-contract-review".to_string(),
            name: "Contract review".to_string(),
            vertical: "Legal".to_string(),
            description: "First-pass clause extraction, redlining and matter summarisation with privileged material kept inside the firm."
                .to_string(),
            models: vec![
                "Llama-3.1-8B-Instruct-Q4_K_M.gguf".to_string(),
                "Mistral-Nemo-12B-Instruct-Q4_K_M.gguf".to_string(),
            ],
            mcp_servers: vec![
                "filesystem".to_string(),
                "memory".to_string(),
            ],
            policy: json_object(&[
                ("data_classification", serde_json::Value::String("privileged".to_string())),
                ("force_local_only", serde_json::Value::Bool(true)),
                ("allowed_models", json_array(&[
                    "Llama-3.1-8B-Instruct-Q4_K_M.gguf",
                    "Mistral-Nemo-12B-Instruct-Q4_K_M.gguf",
                ])),
                ("human_review_required", serde_json::Value::Bool(true)),
                ("require_signed_receipts", serde_json::Value::Bool(true)),
            ]),
            compliance_controls: vec![
                "Attorney-client privilege preservation reviewed by counsel".to_string(),
                "Client data separation per matter".to_string(),
                "Human approval recorded before any redline is issued".to_string(),
                "Retention and legal-hold settings documented".to_string(),
                "Audit log exported with each matter file".to_string(),
            ],
        },
        StarterKit {
            id: "finance-sec17a4".to_string(),
            name: "SEC 17a-4 review".to_string(),
            vertical: "Financial services".to_string(),
            description: "Summarise communications and policy documents for supervised review while preserving immutable, timestamped records."
                .to_string(),
            models: vec![
                "Qwen2.5-7B-Instruct-Q4_K_M.gguf".to_string(),
                "Llama-3.1-8B-Instruct-Q4_K_M.gguf".to_string(),
            ],
            mcp_servers: vec![
                "filesystem".to_string(),
                "memory".to_string(),
            ],
            policy: json_object(&[
                ("data_classification", serde_json::Value::String("confidential".to_string())),
                ("force_local_only", serde_json::Value::Bool(true)),
                ("allowed_models", json_array(&[
                    "Qwen2.5-7B-Instruct-Q4_K_M.gguf",
                    "Llama-3.1-8B-Instruct-Q4_K_M.gguf",
                ])),
                ("immutable_audit_log", serde_json::Value::Bool(true)),
                ("require_signed_receipts", serde_json::Value::Bool(true)),
            ]),
            compliance_controls: vec![
                "WORM-equivalent retention policy configured for generated records".to_string(),
                "SEC Rule 17a-4 record-keeping requirements mapped to retained artefacts".to_string(),
                "Supervisor approval captured in the receipt chain".to_string(),
                "FINRA/SEC examination export tested".to_string(),
                "Time synchronisation verified for audit timestamps".to_string(),
            ],
        },
        StarterKit {
            id: "gov-il5-cmmc".to_string(),
            name: "IL5 / CMMC workspace".to_string(),
            vertical: "Government & defense".to_string(),
            description: "Handle CUI in an offline-capable workspace with strict egress, authenticated operators and evidence suitable for assessment."
                .to_string(),
            models: vec![
                "Llama-3.1-8B-Instruct-Q4_K_M.gguf".to_string(),
                "Phi-3-mini-4k-instruct-Q4_K_M.gguf".to_string(),
            ],
            mcp_servers: vec![
                "filesystem".to_string(),
            ],
            policy: json_object(&[
                ("data_classification", serde_json::Value::String("cui".to_string())),
                ("force_local_only", serde_json::Value::Bool(true)),
                ("air_gapped", serde_json::Value::Bool(true)),
                ("deny_all_egress", serde_json::Value::Bool(true)),
                ("allowed_models", json_array(&[
                    "Llama-3.1-8B-Instruct-Q4_K_M.gguf",
                    "Phi-3-mini-4k-instruct-Q4_K_M.gguf",
                ])),
                ("require_signed_receipts", serde_json::Value::Bool(true)),
            ]),
            compliance_controls: vec![
                "CMMC 2.0 control mapping reviewed by the assessment team".to_string(),
                "CUI marking and handling procedures documented".to_string(),
                "Egress deny-all verified with a live check".to_string(),
                "Unique operator identity and MFA enforced".to_string(),
                "Offline model and runtime bundles verified against signed hashes".to_string(),
            ],
        },
    ]
}

/// Look up a kit by its stable id.
pub fn find_kit(id: &str) -> Option<StarterKit> {
    list_kits().into_iter().find(|kit| kit.id == id)
}

/// The human-readable setup steps shown after a kit is applied. Each step is
/// something the operator must do or verify — nothing here claims completion.
pub fn setup_checklist(kit: &StarterKit) -> Vec<String> {
    let mut steps = Vec::new();
    steps.push(format!("Install or verify the models: {}", kit.models.join(", ")));
    steps.push(format!(
        "Review and allow only the MCP servers this workspace needs: {}",
        kit.mcp_servers.join(", ")
    ));
    steps.push("Apply the policy fragment in .openllm/starter-kit.json to your deployment.".to_string());
    steps.push("Confirm local-only routing and the egress allow-list before loading real data.".to_string());
    steps.push("Enable signed receipts and record a test action to prove the audit chain.".to_string());
    for control in &kit.compliance_controls {
        steps.push(format!("Evidence control: {control}"));
    }
    steps.push("Have the responsible reviewer sign off before production use.".to_string());
    steps
}

/// Path of the manifest a kit writes into a workspace.
pub fn manifest_path(workspace: &Path) -> PathBuf {
    workspace.join(MANIFEST_DIR).join(MANIFEST_FILE)
}

/// Read an already-applied manifest, if any.
pub fn applied_kit(workspace: &Path) -> Result<Option<serde_json::Value>, String> {
    let path = manifest_path(workspace);
    match std::fs::read_to_string(&path) {
        Ok(contents) => serde_json::from_str(&contents)
            .map(Some)
            .map_err(|e| format!("Invalid starter kit manifest: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read starter kit manifest: {e}")),
    }
}

fn validate_actor(actor: &str) -> Result<String, String> {
    let actor = actor.trim();
    if actor.is_empty() || actor.len() > MAX_ACTOR_LEN {
        return Err("A valid actor is required to apply a starter kit.".to_string());
    }
    tracing::info!(actor = %actor, kit_apply = true, "starter_kits audit: actor accepted");
    Ok(actor.to_string())
}

/// Governance gate for applying a kit. A kit writes a policy fragment, so it
/// requires `policy:write`. The actor is never the renderer-supplied
/// `created_by`: under governance the signed licence / SSO identity resolved by
/// `rbac::resolve_authoritative_claim` is authoritative. Ungoverned dev
/// installs keep the historical local-operator behaviour (with a WARN log).
pub fn enforce_starter_kit_rbac(db_path: &Path) -> Result<(), String> {
    use crate::team_host::rbac as rbac;

    let conn = rbac::open_governance_db(db_path)?;
    if !rbac::governed_install(&conn) {
        tracing::warn!(
            "No team governance configured; allowing starter-kit apply for the local operator"
        );
        return Ok(());
    }
    let actor = rbac::resolve_authoritative_claim(&conn);
    rbac::require_permission(&conn, &actor, rbac::Permission::PolicyWrite)
        .map_err(|e| e.to_string())
}

/// Apply a kit through the governance-aware path used by the Tauri command.
/// Authorization happens before any file is written.
pub fn apply_kit_with_db(
    db_path: &Path,
    workspace: &Path,
    kit_id: &str,
    force: bool,
    created_by: &str,
) -> Result<KitApplyResult, String> {
    enforce_starter_kit_rbac(db_path)?;
    apply_kit(workspace, kit_id, force, created_by)
}

/// Apply a kit to a workspace by writing `.openllm/starter-kit.json`.
///
/// An existing manifest is never overwritten unless `force` is true. Returns
/// the setup checklist so the caller can present the remaining manual steps.
pub fn apply_kit(
    workspace: &Path,
    kit_id: &str,
    force: bool,
    created_by: &str,
) -> Result<KitApplyResult, String> {
    let created_by = validate_actor(created_by)?;
    let kit = find_kit(kit_id)
        .ok_or_else(|| format!("Unknown starter kit: {kit_id}"))?;
    let workspace_str = workspace.to_string_lossy().trim().to_string();
    if workspace_str.is_empty() {
        return Err("A workspace path is required to apply a starter kit.".to_string());
    }

    let path = manifest_path(workspace);
    let existed = path.exists();
    if existed && !force {
        return Err(
            "A starter kit is already applied to this workspace. Pass force=true to replace it."
                .to_string(),
        );
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Starter kit manifest path has no parent directory.".to_string())?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create .openllm directory: {e}"))?;

    let applied_at = Utc::now().to_rfc3339();
    let checklist = setup_checklist(&kit);
    let manifest = serde_json::json!({
        "schema_version": 1,
        "kit_id": kit.id,
        "kit_name": kit.name,
        "vertical": kit.vertical,
        "applied_at": applied_at,
        "applied_by": created_by,
        "status": "pending",
        "kit": kit,
        "setup_checklist": checklist,
    });
    let contents = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to encode starter kit manifest: {e}"))?;
    std::fs::write(&path, contents)
        .map_err(|e| format!("Failed to write starter kit manifest: {e}"))?;

    Ok(KitApplyResult {
        kit_id: kit.id,
        workspace: workspace_str,
        path: path.to_string_lossy().to_string(),
        applied_by: created_by,
        applied_at,
        checklist,
        created: !existed,
    })
}

// ---------------------------------------------------------------------------
// Tauri command wrappers — register both centrally in lib.rs.
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub fn starter_kit_list() -> Result<Vec<StarterKit>, String> {
    Ok(list_kits())
}

#[tauri::command(rename_all = "snake_case")]
pub fn starter_kit_apply(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace: String,
    kit_id: String,
    force: Option<bool>,
    created_by: String,
) -> Result<KitApplyResult, String> {
    apply_kit_with_db(
        db_path.as_path(),
        Path::new(workspace.trim()),
        &kit_id,
        force.unwrap_or(false),
        &created_by,
    )
}

/// Full reviewable details for a shipped kit (README, manifest, file list).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct StarterKitDetailsView {
    pub kit_id: String,
    pub readme: String,
    pub manifest: String,
    pub files: Vec<String>,
}

pub fn starter_kit_details_impl(kit_id: &str) -> Result<StarterKitDetailsView, String> {
    let kit = find_kit(kit_id).ok_or_else(|| format!("Unknown starter kit: {kit_id}"))?;
    let readme = format!(
        "# {}\n\n{}\n\nVertical: {}\n\nCurated models: {}\nMCP servers: {}\n\nCompliance controls to evidence:\n{}\n",
        kit.name,
        kit.description,
        kit.vertical,
        kit.models.join(", "),
        kit.mcp_servers.join(", "),
        kit.compliance_controls
            .iter()
            .map(|c| format!("- {c}"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    let manifest = serde_json::to_string_pretty(&kit)
        .map_err(|e| format!("Failed to encode starter kit manifest: {e}"))?;
    let files = vec![".openllm/starter-kit.json".to_string()];
    Ok(StarterKitDetailsView {
        kit_id: kit.id,
        readme,
        manifest,
        files,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub fn starter_kit_details(kit_id: String) -> Result<StarterKitDetailsView, String> {
    starter_kit_details_impl(&kit_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ships_four_distinct_kits() {
        let kits = list_kits();
        assert_eq!(kits.len(), 4);
        let ids: Vec<&str> = kits.iter().map(|k| k.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "healthcare-clinical-documentation",
                "legal-contract-review",
                "finance-sec17a4",
                "gov-il5-cmmc",
            ]
        );
        assert!(find_kit("gov-il5-cmmc").is_some());
        assert!(find_kit("does-not-exist").is_none());
        for kit in &kits {
            assert!(!kit.models.is_empty());
            assert!(!kit.mcp_servers.is_empty());
            assert!(!kit.compliance_controls.is_empty());
            assert!(kit.policy.get("force_local_only").is_some());
            assert!(!setup_checklist(kit).is_empty());
        }
    }

    #[test]
    fn kits_use_real_marketplace_mcp_ids_and_curated_content() {
        // Mirror the frontend marketplace so a kit can never point at a server
        // the product does not actually ship.
        let marketplace: serde_json::Value =
            serde_json::from_str(include_str!("../../src/data/mcpMarketplace.json")).unwrap();
        let real_ids: Vec<&str> = marketplace
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|entry| entry["id"].as_str())
            .collect();

        for kit in list_kits() {
            assert!(!kit.models.is_empty(), "{} has no models", kit.id);
            assert!(!kit.mcp_servers.is_empty(), "{} has no MCP servers", kit.id);
            assert!(!kit.compliance_controls.is_empty(), "{} has no controls", kit.id);
            assert!(kit.policy.is_object(), "{} has no policy fragment", kit.id);
            for model in &kit.models {
                assert!(model.ends_with(".gguf") && !model.is_empty());
            }
            for server in &kit.mcp_servers {
                assert!(
                    real_ids.contains(&server.as_str()),
                    "{} references unknown MCP server '{}'",
                    kit.id,
                    server
                );
            }
        }
    }

    #[test]
    fn details_are_populated_for_every_kit() {
        for kit in list_kits() {
            let details = starter_kit_details_impl(&kit.id).unwrap();
            assert_eq!(details.kit_id, kit.id);
            assert!(details.readme.contains(&kit.name));
            assert!(details.readme.contains("Compliance controls"));
            assert!(details.manifest.contains("\"models\""));
            assert_eq!(details.files, vec![".openllm/starter-kit.json"]);
        }
        assert!(starter_kit_details_impl("unknown").is_err());
    }

    #[test]
    fn apply_writes_manifest_and_checklist() {
        let dir = tempfile::tempdir().expect("tempdir");
        let result = apply_kit(
            dir.path(),
            "healthcare-clinical-documentation",
            false,
            "alice@example.com",
        )
        .expect("apply kit");
        assert!(result.created);
        assert!(result.path.ends_with(".openllm\\starter-kit.json") || result.path.ends_with(".openllm/starter-kit.json"));
        assert_eq!(result.applied_by, "alice@example.com");
        assert!(result.checklist.iter().any(|s| s.contains("BAA")));

        let manifest = applied_kit(dir.path()).unwrap().expect("manifest exists");
        assert_eq!(manifest["kit_id"], "healthcare-clinical-documentation");
        assert_eq!(manifest["status"], "pending");
        assert_eq!(manifest["applied_by"], "alice@example.com");
        assert!(manifest["setup_checklist"].as_array().unwrap().len() > 5);
    }

    #[test]
    fn apply_requires_force_to_overwrite() {
        let dir = tempfile::tempdir().expect("tempdir");
        apply_kit(dir.path(), "legal-contract-review", false, "alice").unwrap();

        let err = apply_kit(dir.path(), "finance-sec17a4", false, "alice").unwrap_err();
        assert!(err.contains("force=true"), "unexpected error: {err}");

        let forced = apply_kit(dir.path(), "finance-sec17a4", true, "bob").expect("forced apply");
        assert!(!forced.created);
        let manifest = applied_kit(dir.path()).unwrap().unwrap();
        assert_eq!(manifest["kit_id"], "finance-sec17a4");
        assert_eq!(manifest["applied_by"], "bob");
    }

    #[test]
    fn apply_validates_actor_and_kit() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert!(apply_kit(dir.path(), "legal-contract-review", false, "  ").is_err());
        assert!(apply_kit(dir.path(), "unknown", false, "alice").is_err());
    }
}
