use crate::lsp::manager::LspManager;

#[tauri::command]
pub fn lsp_start_server(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
) -> Result<String, String> {
    manager.start_server(&workspace_root, &file_path)
}

#[tauri::command]
pub fn lsp_stop_server(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    language: String,
) -> Result<(), String> {
    manager.stop_server(&workspace_root, &language)
}

#[tauri::command]
pub fn lsp_go_to_definition(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<Vec<crate::lsp::manager::LspDefinitionResult>, String> {
    manager.go_to_definition(&workspace_root, &file_path, line, character)
}

#[tauri::command]
pub fn lsp_find_references(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<Vec<crate::lsp::manager::LspReferenceItem>, String> {
    manager.find_references(&workspace_root, &file_path, line, character)
}

#[tauri::command]
pub fn lsp_hover(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<crate::lsp::manager::LspHoverResult, String> {
    manager.hover(&workspace_root, &file_path, line, character)
}

#[tauri::command]
pub fn lsp_document_symbols(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    file_path: String,
) -> Result<Vec<crate::lsp::manager::LspSymbolItem>, String> {
    manager.document_symbols(&workspace_root, &file_path)
}

#[tauri::command]
pub fn lsp_workspace_symbols(
    manager: tauri::State<'_, LspManager>,
    workspace_root: String,
    query: String,
    file_path: String,
) -> Result<Vec<crate::lsp::manager::LspSymbolItem>, String> {
    manager.workspace_symbols(&workspace_root, &query, &file_path)
}

#[tauri::command]
pub fn lsp_detect_language(
    file_path: String,
) -> crate::lsp::manager::LspLanguageInfo {
    crate::lsp::manager::LspManager::detect_language(&file_path)
}
