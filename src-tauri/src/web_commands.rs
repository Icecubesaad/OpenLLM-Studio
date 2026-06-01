use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

/// Fetch a URL and return its content as markdown.
/// Strips script, style, nav, and other non-content elements.
#[tauri::command]
pub async fn web_fetch(
    url: String,
    max_chars: Option<u32>,
) -> Result<String, String> {
    // Validate URL
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL must start with http:// or https://".to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent("OpenLLM-Studio/0.2")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch URL: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), url));
    }

    let html = response
        .text()
        .await
        .map_err(|e| format!("Failed to read response body: {}", e))?;

    // Strip script, style, nav, footer, header elements using a simple approach
    let cleaned = strip_non_content(&html);

    // Convert to markdown
    let markdown = html2md::parse_html(&cleaned);

    // Trim whitespace
    let trimmed = markdown.trim().to_string();

    // Apply max_chars limit (truncate intelligently)
    let limit = max_chars.unwrap_or(8000) as usize;
    if trimmed.len() > limit {
        let truncated = &trimmed[..limit];
        // Find last newline to avoid cutting mid-word
        if let Some(last_nl) = truncated.rfind('\n') {
            let cut = &trimmed[..last_nl];
            return Ok(format!("{}...\n\n[Content truncated at {} characters]",
                cut, limit));
        }
        return Ok(format!("{}...\n\n[Content truncated at {} characters]",
            &trimmed[..limit.saturating_sub(50)], limit));
    }

    Ok(trimmed)
}

/// Simple HTML tag stripping for non-content elements.
/// Uses regex to remove script, style, nav, header, footer, aside tags and their content.
fn strip_non_content(html: &str) -> String {
    let re = regex::Regex::new(
        r"(?is)<(script|style|nav|header|footer|aside)[^>]*>.*?</\1\s*>"
    ).unwrap();
    let result = re.replace_all(html, "");
    result.to_string()
}

/// Search the web using Brave Search API.
/// The API key is read from the optimization_settings table in the DB.
#[tauri::command]
pub async fn web_search(
    query: String,
    count: Option<u32>,
    db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<WebSearchResult>, String> {
    if query.trim().is_empty() {
        return Err("Search query is empty".to_string());
    }

    // Read API key from DB
    let api_key = read_brave_api_key(db_path.as_path())?;

    if api_key.is_empty() {
        return Err("Brave Search API key is not configured. Set it in Settings > API Keys.".to_string());
    }

    let result_count = count.unwrap_or(5).min(10);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let response = client
        .get("https://api.search.brave.com/res/v1/web/search")
        .header("Accept", "application/json")
        .header("Accept-Encoding", "gzip")
        .header("X-Subscription-Token", &api_key)
        .query(&[
            ("q", query.as_str()),
            ("count", &result_count.to_string()),
        ])
        .send()
        .await
        .map_err(|e| format!("Brave Search API request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 401 {
            return Err("Brave Search API key is invalid. Check your key in Settings.".to_string());
        }
        return Err(format!("Brave Search API returned HTTP {}: {}", status.as_u16(), body));
    }

    #[derive(Deserialize)]
    struct BraveResponse {
        web: Option<BraveWeb>,
    }

    #[derive(Deserialize)]
    struct BraveWeb {
        results: Option<Vec<BraveResult>>,
    }

    #[derive(Deserialize)]
    struct BraveResult {
        title: Option<String>,
        url: Option<String>,
        description: Option<String>,
    }

    let brave_resp: BraveResponse = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse Brave Search response: {}", e))?;

    let results = brave_resp
        .web
        .and_then(|w| w.results)
        .unwrap_or_default();

    let search_results: Vec<WebSearchResult> = results
        .into_iter()
        .map(|r| WebSearchResult {
            title: r.title.unwrap_or_default(),
            url: r.url.unwrap_or_default(),
            snippet: r.description.unwrap_or_default(),
        })
        .collect();

    if search_results.is_empty() {
        return Ok(vec![WebSearchResult {
            title: "No results".to_string(),
            url: String::new(),
            snippet: format!("No results found for: {}", query),
        }]);
    }

    Ok(search_results)
}

fn read_brave_api_key(db_path: &std::path::Path) -> Result<String, String> {
    let conn = rusqlite::Connection::open(db_path)
        .map_err(|e| format!("DB error: {}", e))?;

    let result: Result<String, _> = conn.query_row(
        "SELECT brave_api_key FROM optimization_settings WHERE id = 1",
        [],
        |row| row.get(0),
    );

    match result {
        Ok(key) => Ok(key),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(String::new()),
        Err(e) => Err(format!("Failed to read Brave API key: {}", e)),
    }
}
