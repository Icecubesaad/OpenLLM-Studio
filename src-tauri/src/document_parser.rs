use std::io::Read;
use std::path::Path;

/// Tauri command: parse a document (PDF, DOCX, TXT) and return its text.
#[tauri::command]
pub fn parse_document(path: String) -> Result<String, String> {
    parse_document_inner(&path)
}

/// Extract text from a PDF file using lopdf.
fn extract_pdf_text(path: &str) -> Result<String, String> {
    let doc = lopdf::Document::load(path).map_err(|e| format!("Failed to load PDF: {}", e))?;
    let mut text = String::new();
    for (page_id, _) in doc.page_iter() {
        if let Ok(page_text) = doc.extract_text(&[page_id]) {
            text.push_str(&page_text);
            text.push('\n');
        }
    }
    if text.is_empty() {
        return Err("No extractable text found in PDF".to_string());
    }
    Ok(text)
}

/// Extract text from a .docx file (ZIP of XML).
fn extract_docx_text(path: &str) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("Failed to open DOCX: {}", e))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("Failed to read DOCX archive: {}", e))?;

    // Main content is in word/document.xml
    let mut doc_xml = archive
        .by_name("word/document.xml")
        .map_err(|_| "Invalid DOCX: missing word/document.xml".to_string())?;

    let mut xml_bytes = Vec::new();
    doc_xml
        .read_to_end(&mut xml_bytes)
        .map_err(|e| format!("Failed to read document.xml: {}", e))?;

    // Parse XML and collect text from <w:t> elements
    let mut text = String::new();
    let mut in_t_element = false;

    let mut reader = quick_xml::Reader::from_reader(&xml_bytes[..]);
    loop {
        match reader.read_event() {
            Ok(quick_xml::events::Event::Start(ref e))
                if e.name().as_ref() == b"w:t" || e.name().as_ref() == b"t" =>
            {
                in_t_element = true;
            }
            Ok(quick_xml::events::Event::End(ref e))
                if e.name().as_ref() == b"w:t" || e.name().as_ref() == b"t" =>
            {
                in_t_element = false;
                text.push('\n');
            }
            Ok(quick_xml::events::Event::Text(ref t)) if in_t_element => {
                if let Ok(decoded) = t.unescape() {
                    text.push_str(&decoded);
                }
            }
            Ok(quick_xml::events::Event::Eof) => break,
            Err(e) => return Err(format!("XML parse error: {}", e)),
            _ => {}
        }
    }

    if text.trim().is_empty() {
        return Err("No extractable text found in DOCX".to_string());
    }
    Ok(text.trim().to_string())
}

/// Extract text from a plain text file.
fn extract_txt_text(path: &str) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| format!("Failed to read text file: {}", e))
}

/// Parse a document at the given path and return its text content.
/// Supported formats: .pdf, .docx, .txt (and any text file).
fn parse_document_inner(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "pdf" => extract_pdf_text(path),
        "docx" => extract_docx_text(path),
        "txt" | "md" | "csv" | "json" | "xml" | "yaml" | "yml" | "toml" | "ini"
        | "cfg" | "conf" | "log" | "env" | "ts" | "tsx" | "js" | "jsx" | "py"
        | "rs" | "go" | "java" | "rb" | "c" | "cpp" | "h" | "hpp" | "css" | "scss"
        | "less" | "html" | "htm" | "sql" | "sh" | "bash" | "zsh" | "bat" | "ps1"
        | "vue" | "svelte" | "astro" | "mjs" | "cjs" | "mts" | "cts" => {
            extract_txt_text(path)
        }
        _ => {
            // For unknown extensions, try reading as text
            extract_txt_text(path)
        }
    }
}
