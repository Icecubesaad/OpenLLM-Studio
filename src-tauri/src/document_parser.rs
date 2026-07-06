use std::io::{Cursor, Read};

/// Tauri command: parse a document (PDF, DOCX, TXT) from in-memory bytes.
#[tauri::command]
pub fn parse_document(name: String, data: Vec<u8>) -> Result<String, String> {
    parse_document_inner(&name, &data)
}

/// Extract text from a PDF from in-memory bytes.
fn extract_pdf_text(data: &[u8]) -> Result<String, String> {
    let doc = lopdf::Document::load_mem(data).map_err(|e| format!("Failed to load PDF: {}", e))?;
    
    // Try primary extraction method
    let mut text = String::new();
    for (page_id, _) in doc.page_iter() {
        if let Ok(page_text) = doc.extract_text(&[page_id]) {
            if !page_text.trim().is_empty() {
                text.push_str(&page_text);
                text.push('\n');
            }
        }
    }
    
    if !text.trim().is_empty() {
        return Ok(text);
    }
    
    // Fallback: try extracting from content streams directly
    let fallback_text = extract_pdf_text_fallback(&doc);
    if !fallback_text.trim().is_empty() {
        return Ok(fallback_text);
    }
    
    Err("No extractable text found in PDF. This may be a scanned document or image-based PDF.".to_string())
}

/// Fallback text extraction by parsing content streams directly.
fn extract_pdf_text_fallback(doc: &lopdf::Document) -> String {
    let mut text = String::new();
    
    for (obj_num, gen_num) in doc.page_iter() {
        if let Ok(content_stream) = doc.get_page_content((obj_num, gen_num)) {
            let page_text = parse_content_stream_for_text(&content_stream);
            if !page_text.is_empty() {
                text.push_str(&page_text);
                text.push('\n');
            }
        }
    }
    
    text
}

/// Parse a PDF content stream and extract text operations (Tj, TJ, ', ")
fn parse_content_stream_for_text(content: &[u8]) -> String {
    let mut text = String::new();
    
    let bytes = content;
    let len = bytes.len();
    let mut i = 0;
    let mut in_text = false;
    
    while i < len {
        // Check for BT (Begin Text) operator
        if i + 1 < len && bytes[i] == b'B' && bytes[i + 1] == b'T' {
            // Check it's a standalone operator (preceded by whitespace or newline)
            if i == 0 || bytes[i - 1] == b'\n' || bytes[i - 1] == b'\r' || bytes[i - 1] == b' ' {
                in_text = true;
                i += 2;
                continue;
            }
        }
        
        // Check for ET (End Text) operator
        if i + 1 < len && bytes[i] == b'E' && bytes[i + 1] == b'T' {
            if i == 0 || bytes[i - 1] == b'\n' || bytes[i - 1] == b'\r' || bytes[i - 1] == b' ' {
                in_text = false;
                i += 2;
                continue;
            }
        }
        
        if in_text {
            // Look for string literals in parentheses: (text)
            if bytes[i] == b'(' {
                let mut j = i + 1;
                let mut depth = 1;
                let mut string_bytes = Vec::new();
                
                while j < len && depth > 0 {
                    match bytes[j] {
                        b'(' => {
                            depth += 1;
                            string_bytes.push(b'(');
                        }
                        b')' => {
                            depth -= 1;
                            if depth > 0 {
                                string_bytes.push(b')');
                            }
                        }
                        b'\\' if j + 1 < len => {
                            j += 1;
                            match bytes[j] {
                                b'n' => string_bytes.push(b'\n'),
                                b'r' => string_bytes.push(b'\r'),
                                b't' => string_bytes.push(b'\t'),
                                b'\\' => string_bytes.push(b'\\'),
                                b'(' => string_bytes.push(b'('),
                                b')' => string_bytes.push(b')'),
                                other => string_bytes.push(other),
                            }
                        }
                        other => string_bytes.push(other),
                    }
                    j += 1;
                }
                
                if let Ok(s) = String::from_utf8(string_bytes) {
                    text.push_str(&s);
                }
                
                i = j + 1;
                continue;
            }
            
            // Look for hex strings: <hex>
            if bytes[i] == b'<' && i + 1 < len && bytes[i + 1] != b'<' {
                let mut j = i + 1;
                let mut hex_str = Vec::new();
                
                while j < len && bytes[j] != b'>' {
                    if bytes[j].is_ascii_hexdigit() {
                        hex_str.push(bytes[j]);
                    }
                    j += 1;
                }
                
                // Decode hex string (UTF-16BE or ASCII)
                if !hex_str.is_empty() {
                    let hex_bytes = hex_to_bytes(&hex_str);
                    if hex_bytes.len() >= 2 && hex_bytes[0] == 0xFE && hex_bytes[1] == 0xFF {
                        // UTF-16 BOM
                        if let Ok(s) = decode_utf16be(&hex_bytes[2..]) {
                            text.push_str(&s);
                        }
                    } else if let Ok(s) = String::from_utf8(hex_bytes) {
                        text.push_str(&s);
                    }
                }
                
                i = j + 1;
                continue;
            }
        }
        
        i += 1;
    }
    
    text
}

/// Decode UTF-16BE bytes to string
fn decode_utf16be(data: &[u8]) -> Result<String, std::string::FromUtf16Error> {
    let mut utf16 = Vec::new();
    let mut i = 0;
    while i + 1 < data.len() {
        utf16.push(u16::from_be_bytes([data[i], data[i + 1]]));
        i += 2;
    }
    String::from_utf16(&utf16)
}

/// Convert hex digit bytes to actual bytes
fn hex_to_bytes(hex: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut i = 0;
    while i + 1 < hex.len() {
        let high = hex_digit_value(hex[i]);
        let low = hex_digit_value(hex[i + 1]);
        bytes.push((high << 4) | low);
        i += 2;
    }
    // Handle odd length
    if i < hex.len() {
        bytes.push(hex_digit_value(hex[i]) << 4);
    }
    bytes
}

fn hex_digit_value(byte: u8) -> u8 {
    match byte {
        b'0'..=b'9' => byte - b'0',
        b'a'..=b'f' => byte - b'a' + 10,
        b'A'..=b'F' => byte - b'A' + 10,
        _ => 0,
    }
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
