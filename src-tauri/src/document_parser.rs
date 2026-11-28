use std::io::{Cursor, Read};

/// Tauri command: parse a document (PDF, DOCX, TXT, …) from in-memory bytes.
/// Always returns `Ok` with either extracted text or a short note the LLM can
/// understand when the format is unsupported / unreadable — callers should
/// inject the returned string into the model context.
#[tauri::command]
pub fn parse_document(name: String, data: Vec<u8>) -> Result<String, String> {
    Ok(parse_document_inner(&name, &data))
}

fn attachment_note(name: &str, detail: &str) -> String {
    format!("[Attachment \"{name}\": {detail}]")
}

fn unsupported_extension_note(name: &str, ext: &str) -> String {
    attachment_note(
        name,
        &format!(
            "cannot extract text from .{ext} files. \
             Supported: PDF, DOCX, and plain-text formats (txt, md, csv, json, xml, yaml, \
             source code, etc.). Convert the file or paste the relevant content."
        ),
    )
}

/// Extract text from a PDF from in-memory bytes.
fn extract_pdf_text(data: &[u8]) -> Result<String, String> {
    let doc = lopdf::Document::load_mem(data).map_err(|e| format!("Failed to load PDF: {e}"))?;

    // lopdf::Document::extract_text expects 1-based *page numbers* (keys from
    // get_pages), NOT object ids. page_iter() yields ObjectId — using those as
    // page numbers made PDF extraction fail for essentially every real PDF.
    let page_numbers: Vec<u32> = doc.get_pages().keys().copied().collect();
    if page_numbers.is_empty() {
        return Err("PDF has no pages".to_string());
    }

    if let Ok(text) = doc.extract_text(&page_numbers) {
        if !text.trim().is_empty() {
            return Ok(text);
        }
    }

    // Fallback: scrape content streams for literal strings (works for simple PDFs).
    let fallback_text = extract_pdf_text_fallback(&doc);
    if !fallback_text.trim().is_empty() {
        return Ok(fallback_text);
    }

    Err(
        "no extractable text found in this PDF (it may be scanned or image-based)"
            .to_string(),
    )
}

/// Fallback text extraction by parsing content streams directly.
fn extract_pdf_text_fallback(doc: &lopdf::Document) -> String {
    let mut text = String::new();

    for page_id in doc.page_iter() {
        if let Ok(content_stream) = doc.get_page_content(page_id) {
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

                if !hex_str.is_empty() {
                    let hex_bytes = hex_to_bytes(&hex_str);
                    if hex_bytes.len() >= 2 && hex_bytes[0] == 0xFE && hex_bytes[1] == 0xFF {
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

fn decode_utf16be(data: &[u8]) -> Result<String, std::string::FromUtf16Error> {
    let mut utf16 = Vec::new();
    let mut i = 0;
    while i + 1 < data.len() {
        utf16.push(u16::from_be_bytes([data[i], data[i + 1]]));
        i += 2;
    }
    String::from_utf16(&utf16)
}

fn hex_to_bytes(hex: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut i = 0;
    while i + 1 < hex.len() {
        let high = hex_digit_value(hex[i]);
        let low = hex_digit_value(hex[i + 1]);
        bytes.push((high << 4) | low);
        i += 2;
    }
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
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Failed to read DOCX archive: {e}"))?;

    let mut doc_xml = archive
        .by_name("word/document.xml")
        .map_err(|_| "Invalid DOCX: missing word/document.xml".to_string())?;

    let mut xml_bytes = Vec::new();
    doc_xml
        .read_to_end(&mut xml_bytes)
        .map_err(|e| format!("Failed to read document.xml: {e}"))?;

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
            Err(e) => return Err(format!("XML parse error: {e}")),
            _ => {}
        }
    }

    if text.trim().is_empty() {
        return Err("no extractable text found in DOCX".to_string());
    }
    Ok(text.trim().to_string())
}

/// Decode bytes as text (UTF-8 with BOM strip, UTF-16 LE/BE, then lossy UTF-8).
fn extract_txt_text(data: &[u8]) -> Result<String, String> {
    if data.is_empty() {
        return Ok(String::new());
    }

    // UTF-8 BOM
    if data.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Ok(String::from_utf8_lossy(&data[3..]).into_owned());
    }
    // UTF-16 BE BOM
    if data.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16be(&data[2..]).map_err(|e| format!("Failed to decode UTF-16 BE: {e}"));
    }
    // UTF-16 LE BOM
    if data.starts_with(&[0xFF, 0xFE]) {
        let mut utf16 = Vec::new();
        let mut i = 2;
        while i + 1 < data.len() {
            utf16.push(u16::from_le_bytes([data[i], data[i + 1]]));
            i += 2;
        }
        return String::from_utf16(&utf16).map_err(|e| format!("Failed to decode UTF-16 LE: {e}"));
    }

    match String::from_utf8(data.to_vec()) {
        Ok(s) => Ok(s),
        Err(_) => {
            // Reject clearly binary payloads (NUL-heavy / low printable ratio).
            if looks_binary(data) {
                return Err("file appears to be binary, not plain text".to_string());
            }
            Ok(String::from_utf8_lossy(data).into_owned())
        }
    }
}

fn looks_binary(data: &[u8]) -> bool {
    let sample = &data[..data.len().min(4096)];
    if sample.is_empty() {
        return false;
    }
    let nul = sample.iter().filter(|&&b| b == 0).count();
    if nul > sample.len() / 20 {
        return true;
    }
    let non_text = sample
        .iter()
        .filter(|&&b| b < 0x09 || (b > 0x0D && b < 0x20) || b == 0x7F)
        .count();
    non_text * 100 / sample.len() > 30
}

fn is_plain_text_extension(ext: &str) -> bool {
    matches!(
        ext,
        "txt"
            | "md"
            | "markdown"
            | "csv"
            | "tsv"
            | "json"
            | "jsonl"
            | "xml"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "log"
            | "env"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "py"
            | "rs"
            | "go"
            | "java"
            | "rb"
            | "c"
            | "cpp"
            | "cc"
            | "cxx"
            | "h"
            | "hpp"
            | "cs"
            | "css"
            | "scss"
            | "less"
            | "html"
            | "htm"
            | "sql"
            | "sh"
            | "bash"
            | "zsh"
            | "bat"
            | "cmd"
            | "ps1"
            | "vue"
            | "svelte"
            | "astro"
            | "mjs"
            | "cjs"
            | "mts"
            | "cts"
            | "kt"
            | "swift"
            | "php"
            | "r"
            | "lua"
            | "pl"
            | "pm"
            | "tex"
            | "rst"
            | "org"
            | "gitignore"
            | "dockerfile"
            | "makefile"
            | "cmake"
            | "gradle"
            | "properties"
            | "lock"
            | "svg" // SVG is XML text
    )
}

/// Parse a document from in-memory bytes. The extension is detected from the filename.
/// Never panics; returns either extracted text or an LLM-facing note.
fn parse_document_inner(name: &str, data: &[u8]) -> String {
    let ext = name
        .rsplit('.')
        .next()
        .filter(|e| !e.is_empty() && *e != name)
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    // Extension-less names (e.g. "Makefile", "Dockerfile") — try as text.
    if ext.is_empty() {
        return match extract_txt_text(data) {
            Ok(t) if !t.trim().is_empty() => t,
            Ok(_) => attachment_note(name, "file is empty"),
            Err(e) => attachment_note(name, &e),
        };
    }

    match ext.as_str() {
        "pdf" => match extract_pdf_text(data) {
            Ok(t) => t,
            Err(e) => attachment_note(name, &e),
        },
        "docx" => match extract_docx_text(data) {
            Ok(t) => t,
            Err(e) => attachment_note(name, &e),
        },
        // Explicit binary office/image formats — do not attempt text decode.
        "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "odt" | "ods" | "odp" | "rtf"
        | "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "tiff" | "tif"
        | "mp3" | "mp4" | "wav" | "avi" | "mov" | "mkv" | "webm" | "zip" | "rar"
        | "7z" | "gz" | "tar" | "bz2" | "xz" | "exe" | "dll" | "so" | "dylib"
        | "bin" | "dat" | "wasm" | "class" | "o" | "a" | "lib" | "pdb" | "dmg"
        | "iso" | "img" | "apk" | "ipa" | "woff" | "woff2" | "ttf" | "otf"
        | "eot" | "sqlite" | "db" | "parquet" | "feather" | "pkl" | "pickle"
        | "pt" | "pth" | "onnx" | "gguf" | "safetensors" => unsupported_extension_note(name, &ext),
        e if is_plain_text_extension(e) => match extract_txt_text(data) {
            Ok(t) => t,
            Err(e) => attachment_note(name, &e),
        },
        other => {
            // Unknown extension: only accept if it looks like text.
            match extract_txt_text(data) {
                Ok(t) if !looks_binary(data) && !t.trim().is_empty() => t,
                Ok(_) | Err(_) => unsupported_extension_note(name, other),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_txt_roundtrip() {
        let out = parse_document_inner("notes.txt", b"hello world");
        assert_eq!(out, "hello world");
    }

    #[test]
    fn utf8_bom_stripped() {
        let mut data = vec![0xEF, 0xBB, 0xBF];
        data.extend_from_slice(b"bom text");
        let out = parse_document_inner("a.txt", &data);
        assert_eq!(out, "bom text");
    }

    #[test]
    fn unsupported_extension_is_graceful_note() {
        let out = parse_document_inner("photo.png", &[0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0]);
        assert!(out.contains("cannot extract text from .png"), "{out}");
        assert!(out.contains("photo.png"), "{out}");
    }

    #[test]
    fn pdf_page_numbers_use_get_pages_keys() {
        // Minimal valid-ish empty path: load_mem will fail; we only assert the
        // helper note path for corrupt data doesn't panic.
        let out = parse_document_inner("x.pdf", b"%PDF-1.4 not a real pdf");
        assert!(out.starts_with("[Attachment \"x.pdf\":"), "{out}");
    }
}
