use crate::db::open_native_connection;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebSearchProvider {
    Brave,
    Tavily,
    TinyFish,
    Firecrawl,
}

impl WebSearchProvider {
    fn from_str(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "tavily" => WebSearchProvider::Tavily,
            "tinyfish" => WebSearchProvider::TinyFish,
            "firecrawl" => WebSearchProvider::Firecrawl,
            _ => WebSearchProvider::Brave,
        }
    }

    fn as_str(&self) -> &'static str {
        match self {
            WebSearchProvider::Brave => "brave",
            WebSearchProvider::Tavily => "tavily",
            WebSearchProvider::TinyFish => "tinyfish",
            WebSearchProvider::Firecrawl => "firecrawl",
        }
    }
}

/// Fetch a URL and return its content as markdown.
/// Strips script, style, nav, and other non-content elements.
#[tauri::command]
pub async fn web_fetch(url: String, max_chars: Option<u32>) -> Result<String, String> {
    // Validate URL
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL must start with http:// or https://".to_string());
    }

    // Enforced egress guard: fail before any network call when blocked.
    if let Err(e) = crate::egress::ensure_egress_allowed(&url) {
        return Err(e.to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent("OpenLLM-Studio/0.2")
        .timeout(std::time::Duration::from_secs(15))
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch URL: {}", crate::egress::describe_reqwest_error(&e)))?;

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

    // Apply max_chars limit (truncate intelligently, never mid-codepoint).
    Ok(truncate_markdown(&trimmed, max_chars.unwrap_or(8000) as usize))
}

/// Truncate converted markdown without slicing through a multibyte character.
///
/// `max_chars` is interpreted as a character count (the UI label says
/// "characters"), and every byte offset is obtained from `char_indices()` so a
/// renderer-supplied small limit can never panic on a UTF-8 boundary.
pub fn truncate_markdown(trimmed: &str, limit: usize) -> String {
    if trimmed.chars().count() <= limit {
        return trimmed.to_string();
    }

    // Byte offset after exactly `limit` chars — always a valid char boundary.
    let byte_at = |chars: usize| {
        trimmed
            .char_indices()
            .nth(chars)
            .map(|(byte_index, _)| byte_index)
            .unwrap_or(trimmed.len())
    };

    let head = &trimmed[..byte_at(limit)];
    if let Some(last_nl) = head.rfind('\n') {
        // `last_nl` is the byte index of a single-byte '\n', so `..last_nl`
        // is also a valid boundary.
        format!(
            "{}...\n\n[Content truncated at {} characters]",
            &trimmed[..last_nl], limit
        )
    } else {
        // Step back ~50 chars to avoid a mid-word cut, but for small limits
        // keep the requested amount instead of collapsing to an empty string.
        let keep = if limit > 50 { limit - 50 } else { limit };
        format!(
            "{}...\n\n[Content truncated at {} characters]",
            &trimmed[..byte_at(keep)],
            limit
        )
    }
}

/// Simple HTML tag stripping for non-content elements.
/// Uses regex to remove script, style, nav, header, footer, aside tags and their content.
fn strip_non_content(html: &str) -> String {
    let re = regex::Regex::new(r"(?is)<(script|style|nav|header|footer|aside)[^>]*>.*?</\1\s*>")
        .unwrap();
    let result = re.replace_all(html, "");
    result.to_string()
}

/// Provider endpoint checked by the egress guard before any search request.
fn provider_base_url(provider: WebSearchProvider) -> &'static str {
    match provider {
        WebSearchProvider::Brave => "https://api.search.brave.com",
        WebSearchProvider::Tavily => "https://api.tavily.com",
        WebSearchProvider::TinyFish => "https://api.search.tinyfish.ai",
        WebSearchProvider::Firecrawl => "https://api.firecrawl.dev",
    }
}

fn build_search_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))
}

fn read_search_config(db_path: &std::path::Path) -> Result<(WebSearchProvider, String), String> {
    let conn = open_native_connection(db_path).map_err(|e| format!("DB error: {}", e))?;

    let result: Result<(String, String, String, String, String), _> = conn.query_row(
        "SELECT COALESCE(web_search_provider, 'brave'),
                COALESCE(brave_api_key, ''),
                COALESCE(tavily_api_key, ''),
                COALESCE(tinyfish_api_key, ''),
                COALESCE(firecrawl_api_key, '')
         FROM optimization_settings WHERE id = 1",
        [],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        },
    );

    match result {
        Ok((provider, brave_key, tavily_key, tinyfish_key, firecrawl_key)) => {
            let provider = WebSearchProvider::from_str(&provider);
            let key = match provider {
                WebSearchProvider::Brave => brave_key,
                WebSearchProvider::Tavily => tavily_key,
                WebSearchProvider::TinyFish => tinyfish_key,
                WebSearchProvider::Firecrawl => firecrawl_key,
            };
            Ok((provider, key))
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok((WebSearchProvider::Brave, String::new())),
        Err(e) => Err(format!("Failed to read search configuration: {}", e)),
    }
}

/// Search the web using a configured provider.
/// The provider and API key are read from the optimization_settings table in the DB.
#[tauri::command]
pub async fn web_search(
    query: String,
    count: Option<u32>,
    provider: Option<String>,
    db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<WebSearchResult>, String> {
    if query.trim().is_empty() {
        return Err("Search query is empty".to_string());
    }

    let result_count = count.unwrap_or(5).min(10);

    let (provider, api_key) = match provider {
        Some(p) => {
            let provider = WebSearchProvider::from_str(&p);
            let key = read_provider_api_key(db_path.as_path(), provider)?;
            (provider, key)
        }
        None => read_search_config(db_path.as_path())?,
    };

    if api_key.is_empty() {
        return Err(format!(
            "{} API key is not configured. Set it in Settings > API Keys.",
            provider.as_str()
        ));
    }

    // Enforced egress guard: check the provider endpoint before any request.
    if let Err(e) = crate::egress::ensure_egress_allowed(provider_base_url(provider)) {
        return Err(e.to_string());
    }

    let client = build_search_client()?;

    match provider {
        WebSearchProvider::Brave => search_brave(&client, &query, result_count, &api_key).await,
        WebSearchProvider::Tavily => search_tavily(&client, &query, result_count, &api_key).await,
        WebSearchProvider::TinyFish => {
            search_tinyfish(&client, &query, result_count, &api_key).await
        }
        WebSearchProvider::Firecrawl => {
            search_firecrawl(&client, &query, result_count, &api_key).await
        }
    }
}

fn read_provider_api_key(
    db_path: &std::path::Path,
    provider: WebSearchProvider,
) -> Result<String, String> {
    let conn = open_native_connection(db_path).map_err(|e| format!("DB error: {}", e))?;

    let column = match provider {
        WebSearchProvider::Brave => "brave_api_key",
        WebSearchProvider::Tavily => "tavily_api_key",
        WebSearchProvider::TinyFish => "tinyfish_api_key",
        WebSearchProvider::Firecrawl => "firecrawl_api_key",
    };

    let sql = format!(
        "SELECT COALESCE({}, '') FROM optimization_settings WHERE id = 1",
        column
    );
    let result: Result<String, _> = conn.query_row(&sql, [], |row| row.get(0));

    match result {
        Ok(key) => Ok(key),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(String::new()),
        Err(e) => Err(format!(
            "Failed to read {} API key: {}",
            provider.as_str(),
            e
        )),
    }
}

async fn search_brave(
    client: &reqwest::Client,
    query: &str,
    count: u32,
    api_key: &str,
) -> Result<Vec<WebSearchResult>, String> {
    let response = client
        .get("https://api.search.brave.com/res/v1/web/search")
        .header("Accept", "application/json")
        .header("Accept-Encoding", "gzip")
        .header("X-Subscription-Token", api_key)
        .query(&[("q", query), ("count", &count.to_string())])
        .send()
        .await
        .map_err(|e| format!("Brave Search API request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 401 {
            return Err("Brave Search API key is invalid. Check your key in Settings.".to_string());
        }
        return Err(format!(
            "Brave Search API returned HTTP {}: {}",
            status.as_u16(),
            body
        ));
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

    let results = brave_resp.web.and_then(|w| w.results).unwrap_or_default();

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

fn parse_json_results(body: &serde_json::Value, query: &str) -> Vec<WebSearchResult> {
    let results = body
        .get("results")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let search_results: Vec<WebSearchResult> = results
        .into_iter()
        .map(|r| WebSearchResult {
            title: r
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            url: r
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            snippet: r
                .get("content")
                .and_then(|v| v.as_str())
                .or_else(|| r.get("snippet").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string(),
        })
        .collect();

    if search_results.is_empty() {
        return vec![WebSearchResult {
            title: "No results".to_string(),
            url: String::new(),
            snippet: format!("No results found for: {}", query),
        }];
    }

    search_results
}

async fn search_tavily(
    client: &reqwest::Client,
    query: &str,
    count: u32,
    api_key: &str,
) -> Result<Vec<WebSearchResult>, String> {
    #[derive(Serialize)]
    struct TavilyRequest {
        query: String,
        search_depth: String,
        max_results: u32,
        api_key: String,
    }

    let payload = TavilyRequest {
        query: query.to_string(),
        search_depth: "basic".to_string(),
        max_results: count,
        api_key: api_key.to_string(),
    };

    let response = client
        .post("https://api.tavily.com/search")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Tavily API request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 401 {
            return Err("Tavily API key is invalid. Check your key in Settings.".to_string());
        }
        return Err(format!(
            "Tavily API returned HTTP {}: {}",
            status.as_u16(),
            body
        ));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse Tavily response: {}", e))?;

    Ok(parse_json_results(&body, query))
}

async fn search_tinyfish(
    client: &reqwest::Client,
    query: &str,
    count: u32,
    api_key: &str,
) -> Result<Vec<WebSearchResult>, String> {
    let response = client
        .get("https://api.search.tinyfish.ai")
        .header("X-API-Key", api_key)
        .query(&[("query", query), ("limit", &count.to_string())])
        .send()
        .await
        .map_err(|e| format!("TinyFish API request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 401 {
            return Err("TinyFish API key is invalid. Check your key in Settings.".to_string());
        }
        return Err(format!(
            "TinyFish API returned HTTP {}: {}",
            status.as_u16(),
            body
        ));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse TinyFish response: {}", e))?;

    Ok(parse_provider_results(&body, query))
}

fn parse_provider_results(body: &serde_json::Value, query: &str) -> Vec<WebSearchResult> {
    let results = body
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| body.get("results").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();

    let search_results: Vec<WebSearchResult> = results
        .into_iter()
        .map(|r| WebSearchResult {
            title: r
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            url: r
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            snippet: r
                .get("snippet")
                .and_then(|v| v.as_str())
                .or_else(|| r.get("description").and_then(|v| v.as_str()))
                .or_else(|| r.get("content").and_then(|v| v.as_str()))
                .or_else(|| r.get("markdown").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string(),
        })
        .collect();

    if search_results.is_empty() {
        return vec![WebSearchResult {
            title: "No results".to_string(),
            url: String::new(),
            snippet: format!("No results found for: {}", query),
        }];
    }

    search_results
}

async fn search_firecrawl(
    client: &reqwest::Client,
    query: &str,
    count: u32,
    api_key: &str,
) -> Result<Vec<WebSearchResult>, String> {
    let response = client
        .get("https://api.firecrawl.dev/v1/search")
        .header("Authorization", format!("Bearer {}", api_key))
        .query(&[("query", query), ("limit", &count.to_string())])
        .send()
        .await
        .map_err(|e| format!("Firecrawl API request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 401 {
            return Err("Firecrawl API key is invalid. Check your key in Settings.".to_string());
        }
        return Err(format!(
            "Firecrawl API returned HTTP {}: {}",
            status.as_u16(),
            body
        ));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse Firecrawl response: {}", e))?;

    Ok(parse_provider_results(&body, query))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncation_never_splits_a_multibyte_character() {
        // Each '界' is 3 bytes. Byte slicing at 1/2/4 would panic or corrupt.
        let text = "界界界界界界界界界界界界";
        for limit in [1usize, 2, 4, 7, 11] {
            let out = truncate_markdown(text, limit);
            let head = out.split("...\n\n").next().unwrap();
            assert_eq!(
                head.chars().count(),
                limit,
                "limit {limit} should keep {limit} chars, got {head:?}"
            );
        }
    }

    #[test]
    fn truncation_cuts_at_last_newline_without_panicking_on_multibyte_text() {
        let text = "第一行很长的内容\n第二行内容";
        let out = truncate_markdown(text, 10);
        assert!(out.contains("[Content truncated at 10 characters]"));
        assert!(out.starts_with("第一行很长的内容..."), "{out:?}");
    }

    #[test]
    fn truncation_leaves_short_text_untouched() {
        let text = "短文本止";
        assert_eq!(truncate_markdown(text, 100), text);
    }
}
