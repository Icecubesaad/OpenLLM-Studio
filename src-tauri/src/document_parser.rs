use std::io::{Cursor, Read};

/// Tauri command: parse a document (PDF, DOCX, TXT) from in-memory bytes.
#[tauri::command]
pub fn parse_document(name: String, data: Vec<u8>) -> Result<String, String> {
    parse_document_inner(&name, &data)
}

/// Extract text from a PDF from in-memory bytes.
fn extract_pdf_text(data: &[u8]) -> Result<String, String> {
    let doc = lopdf::Document::load_mem(data).map_err(|e| format!("Failed to load PDF: {}", e))?;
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

/// Extract text from a .docx file (ZIP of XML) from in-memory bytes.
fn extract_docx_text(data: &[u8]) -> Result<String, String> {
    let cursor = Cursor::new(data);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| format!("Failed to read DOCX archive: {}", e))?;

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

/// Extract text from in-memory bytes as UTF-8.
fn extract_txt_text(data: &[u8]) -> Result<String, String> {
    String::from_utf8(data.to_vec()).map_err(|e| format!("Failed to read text file: {}", e))
}

/// Parse a document from in-memory bytes. The extension is detected from the filename.
fn parse_document_inner(name: &str, data: &[u8]) -> Result<String, String> {
    let ext = name
        .rsplit('.')
        .next()
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "pdf" => extract_pdf_text(data),
        "docx" => extract_docx_text(data),
        "txt" | "md" | "csv" | "json" | "xml" | "yaml" | "yml" | "toml" | "ini"
        | "cfg" | "conf" | "log" | "env" | "ts" | "tsx" | "js" | "jsx" | "py"
        | "rs" | "go" | "java" | "rb" | "c" | "cpp" | "h" | "hpp" | "css" | "scss"
        | "less" | "html" | "htm" | "sql" | "sh" | "bash" | "zsh" | "bat" | "ps1"
        | "vue" | "svelte" | "astro" | "mjs" | "cjs" | "mts" | "cts" => {
            extract_txt_text(data)
        }
        _ => {
            // For unknown extensions, try reading as text
            extract_txt_text(data)
        }
    }
}
