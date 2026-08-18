use crate::lsp::manager::LspManager;
use crate::policy::{require_workspace_within_allowed, WorkspaceState};

#[tauri::command]
pub async fn lsp_start_server(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    lsp_start_server_inner(&manager, &workspace_root, &file_path, &workspace_state).await
}

pub(crate) async fn lsp_start_server_inner(
    manager: &LspManager,
    workspace_root: &str,
    file_path: &str,
    workspace_state: &WorkspaceState,
) -> Result<String, String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    let workspace_policy = crate::policy::Policy::new(workspace_root)?;
    let _ = workspace_policy.require_scope(file_path)?;

    manager.start_server(workspace_root, file_path).await
}

#[tauri::command]
pub async fn lsp_stop_server(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    language: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    lsp_stop_server_inner(&manager, &workspace_root, &language, &workspace_state).await
}

pub(crate) async fn lsp_stop_server_inner(
    manager: &LspManager,
    workspace_root: &str,
    language: &str,
    workspace_state: &WorkspaceState,
) -> Result<(), String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    manager.stop_server(workspace_root, language).await
}

#[tauri::command]
pub async fn lsp_go_to_definition(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    line: u32,
    character: u32,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::lsp::manager::LspDefinitionResult>, String> {
    lsp_go_to_definition_inner(
        &manager,
        &workspace_root,
        &file_path,
        line,
        character,
        &workspace_state,
    )
    .await
}

pub(crate) async fn lsp_go_to_definition_inner(
    manager: &LspManager,
    workspace_root: &str,
    file_path: &str,
    line: u32,
    character: u32,
    workspace_state: &WorkspaceState,
) -> Result<Vec<crate::lsp::manager::LspDefinitionResult>, String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    let workspace_policy = crate::policy::Policy::new(workspace_root)?;
    let _ = workspace_policy.require_scope(file_path)?;

    manager
        .go_to_definition(workspace_root, file_path, line, character)
        .await
}

#[tauri::command]
pub async fn lsp_find_references(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    line: u32,
    character: u32,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::lsp::manager::LspReferenceItem>, String> {
    lsp_find_references_inner(
        &manager,
        &workspace_root,
        &file_path,
        line,
        character,
        &workspace_state,
    )
    .await
}

pub(crate) async fn lsp_find_references_inner(
    manager: &LspManager,
    workspace_root: &str,
    file_path: &str,
    line: u32,
    character: u32,
    workspace_state: &WorkspaceState,
) -> Result<Vec<crate::lsp::manager::LspReferenceItem>, String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    let workspace_policy = crate::policy::Policy::new(workspace_root)?;
    let _ = workspace_policy.require_scope(file_path)?;

    manager
        .find_references(workspace_root, file_path, line, character)
        .await
}

#[tauri::command]
pub async fn lsp_hover(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    line: u32,
    character: u32,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<crate::lsp::manager::LspHoverResult, String> {
    lsp_hover_inner(
        &manager,
        &workspace_root,
        &file_path,
        line,
        character,
        &workspace_state,
    )
    .await
}

pub(crate) async fn lsp_hover_inner(
    manager: &LspManager,
    workspace_root: &str,
    file_path: &str,
    line: u32,
    character: u32,
    workspace_state: &WorkspaceState,
) -> Result<crate::lsp::manager::LspHoverResult, String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    let workspace_policy = crate::policy::Policy::new(workspace_root)?;
    let _ = workspace_policy.require_scope(file_path)?;

    manager.hover(workspace_root, file_path, line, character).await
}

#[tauri::command]
pub async fn lsp_document_symbols(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::lsp::manager::LspSymbolItem>, String> {
    lsp_document_symbols_inner(&manager, &workspace_root, &file_path, &workspace_state).await
}

pub(crate) async fn lsp_document_symbols_inner(
    manager: &LspManager,
    workspace_root: &str,
    file_path: &str,
    workspace_state: &WorkspaceState,
) -> Result<Vec<crate::lsp::manager::LspSymbolItem>, String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    let workspace_policy = crate::policy::Policy::new(workspace_root)?;
    let _ = workspace_policy.require_scope(file_path)?;

    manager.document_symbols(workspace_root, file_path).await
}

#[tauri::command]
pub async fn lsp_workspace_symbols(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    query: String,
    file_path: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::lsp::manager::LspSymbolItem>, String> {
    lsp_workspace_symbols_inner(&manager, &workspace_root, &query, &file_path, &workspace_state)
        .await
}

pub(crate) async fn lsp_workspace_symbols_inner(
    manager: &LspManager,
    workspace_root: &str,
    query: &str,
    file_path: &str,
    workspace_state: &WorkspaceState,
) -> Result<Vec<crate::lsp::manager::LspSymbolItem>, String> {
    let allowed_root = workspace_state.get_or_adopt(workspace_root)?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    let workspace_policy = crate::policy::Policy::new(workspace_root)?;
    let _ = workspace_policy.require_scope(file_path)?;

    manager
        .workspace_symbols(workspace_root, query, file_path)
        .await
}

#[tauri::command]
pub async fn lsp_detect_language(
    file_path: String,
) -> crate::lsp::manager::LspLanguageInfo {
    crate::lsp::manager::LspManager::detect_language(&file_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn lsp_start_server_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_start_server_inner(
            &manager,
            outside_dir.path().to_string_lossy().as_ref(),
            outside_dir.path().join("file.ts").to_string_lossy().as_ref(),
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
        let err = result.unwrap_err();
        assert!(
            err.contains("outside workspace root") || err.contains("outside"),
            "unexpected error: {}",
            err
        );
    }

    #[tokio::test]
    async fn lsp_stop_server_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_stop_server_inner(
            &manager,
            outside_dir.path().to_string_lossy().as_ref(),
            "typescript",
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }

    #[tokio::test]
    async fn lsp_go_to_definition_rejects_file_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_go_to_definition_inner(
            &manager,
            workspace_dir.to_string_lossy().as_ref(),
            "../escape.ts",
            0,
            0,
            &workspace_state,
        )
        .await;

        assert!(
            result.is_err(),
            "expected file outside workspace to be rejected"
        );
        let err = result.unwrap_err();
        assert!(
            err.contains("parent-directory traversal") || err.contains("outside"),
            "unexpected error: {}",
            err
        );
    }

    #[tokio::test]
    async fn lsp_find_references_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_find_references_inner(
            &manager,
            outside_dir.path().to_string_lossy().as_ref(),
            outside_dir.path().join("file.ts").to_string_lossy().as_ref(),
            0,
            0,
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }

    #[tokio::test]
    async fn lsp_hover_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_hover_inner(
            &manager,
            outside_dir.path().to_string_lossy().as_ref(),
            outside_dir.path().join("file.ts").to_string_lossy().as_ref(),
            0,
            0,
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }

    #[tokio::test]
    async fn lsp_document_symbols_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_document_symbols_inner(
            &manager,
            outside_dir.path().to_string_lossy().as_ref(),
            outside_dir.path().join("file.ts").to_string_lossy().as_ref(),
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }

    #[tokio::test]
    async fn lsp_workspace_symbols_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = LspManager::new();
        let result = lsp_workspace_symbols_inner(
            &manager,
            outside_dir.path().to_string_lossy().as_ref(),
            "symbol",
            outside_dir.path().join("file.ts").to_string_lossy().as_ref(),
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }
}
