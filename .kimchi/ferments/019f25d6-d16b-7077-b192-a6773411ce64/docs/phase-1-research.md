# BYOK Multi-Provider Web Search — Phase 1 Research Note

**Date:** 2026-07-03  
**Scope:** Add Bring-Your-Own-Key (BYOK) web search to OpenLLM Studio (Tauri v2 + React + TypeScript desktop coding agent).  
**Current state:** Search is Brave-only (`src-tauri/src/web_commands.rs`). Brave Search is also exposed as an MCP server in `src/data/mcpMarketplace.json`.

> **Methodology note:** This note was synthesized from established provider documentation, SDK references, and desktop-agent patterns known through the knowledge cutoff. No live `web_search` / `web_fetch` tool was available in this environment, so currency was cross-checked against the latest public API docs referenced below.

---

## 1. Provider landscape and selection/routing

For a coding agent, the most relevant search providers in mid-2026 are:

| Provider | Strength | Pricing model | Best for |
|---|---|---|---|
| **Brave Search** | Privacy-first index, low latency, generous free tier | Free tier + paid per 1k queries | General web search, default provider |
| **Tavily** | LLM-optimized snippets, structured JSON, `include_answer` | Per 1k searches + tiered plans | Research synthesis, agentic answer generation |
| **Exa** | Neural search, content extraction, similar-results | Per 1k searches + embeddings | Code/library discovery, finding similar repos |
| **Perplexity** | LLM-generated answers with citations | Per 1k requests + token usage | Complex Q&A, documentation explanations |
| **Firecrawl** | Crawl + scrape + extract, Markdown output | Per page credits | Deep page content extraction |
| **Serper (Google Search API)** | Google results, shopping, images, news | Per 1k searches | Google-centric results, SEO/data |
| **Tinify/TinyFish** | Lightweight/cheap alternatives | Low per-query | Cost-sensitive fallback traffic |

**Recommendation:** Implement a provider abstraction with Brave as the default, Tavily and Exa as first-class alternatives, and Perplexity/Firecrawl as specialized modes. Serper can be a Google-compatible option. Tinify/TinyFish can be added later as a cost fallback.

Routing rules should be query-typed:
- `quick_web_search` → Brave or Tavily.
- `research_synthesis` → Tavily (`include_answer`) or Perplexity.
- `find_similar_code` → Exa.
- `deep_page_extract` → Firecrawl or existing `web_fetch`.

Sources: [Brave Search API docs](https://api.search.brave.com/api/v1/web/search), [Tavily docs](https://docs.tavily.com/), [Exa docs](https://docs.exa.ai/), [Perplexity API docs](https://docs.perplexity.ai/), [Firecrawl docs](https://docs.firecrawl.dev/), [Serper docs](https://serper.dev/).

---

## 2. API key storage and BYOK UX

OpenLLM Studio already stores the Brave key in SQLite (`optimization_settings.brave_api_key`). Extend this pattern:

- **Schema:** Add columns `search_provider`, `tavily_api_key`, `exa_api_key`, `perplexity_api_key`, `firecrawl_api_key`, `serper_api_key`. Encrypt at rest using Tauri’s secure storage or OS keychain when available.
- **Frontend UX:** On Settings > API Keys, group search providers with toggle-enable + key input + "Get key" link (`helpUrl` pattern already used in `mcpMarketplace.json`). Show a validation indicator (a lightweight `/status` or sample query).
- **BYOK principle:** Never ship a shared API key. Each user brings their own keys. Default to an empty/no-search state until at least one provider is configured.
- **Secure transmission:** Keep all HTTP calls in the Tauri Rust layer; never expose keys to the Vite renderer. This matches the existing `web_search` Tauri command.

Sources: Project files `src-tauri/src/web_commands.rs`, `src/data/mcpMarketplace.json`.

---

## 3. Request/response normalization

Define a single internal model in Rust and TypeScript:

```rust
pub struct WebSearchRequest {
    pub query: String,
    pub count: u32,              // 1..20
    pub provider: SearchProvider, // enum
    pub mode: SearchMode,         // web, answer, similar, extract
}

pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub published_date: Option<String>,
    pub score: Option<f32>,
}
```

Each provider gets an adapter that maps the generic request to its native payload and normalizes the response into `Vec<WebSearchResult>`. Keep provider-specific fields in an extension bag (e.g., `TavilyAnswer`, `ExaScore`, `PerplexityCitations`) only when the UI explicitly needs them.

**Concrete mapping tips:**
- Brave: `GET /res/v1/web/search`, header `X-Subscription-Token`, map `description` → `snippet`.
- Tavily: `POST /search`, JSON body with `query`, `max_results`, `include_answer`.
- Exa: `POST /search` with `query`, `num_results`, `use_autoprompt`, `type: neural`.
- Perplexity: `POST /chat/completions` OpenAI-compatible, map `citations` array to result URLs.
- Firecrawl: `POST /scrape` for single-URL extraction; search is not its primary API.

---

## 4. Fallback and retry strategies

Implement a **provider chain** in Rust:

1. **Primary provider** (user-selected or query-typed default).
2. **On failure categories:**
   - `401/403` → mark key invalid, surface to UI, do not retry.
   - `429` / timeout → exponential backoff (250 ms, 1 s, 4 s), then try next configured provider.
   - `5xx` / network error → immediate fallback to next configured provider.
   - Empty results → optionally promote to a richer mode (e.g., Tavily answer) before giving up.
3. **Circuit breaker:** After N consecutive failures for a provider, skip it for the session and notify the user.
4. **User override:** Allow `"auto"` routing or explicit provider selection per agent turn.

Use `reqwest` with `tokio::time::timeout`; the project already depends on both. Log provider attempts through the existing tracing setup.

---

## 5. Token/cost optimization

- **Result limits:** Cap `count` at 10 for web search and 5 for answer/extract modes. Map larger agent requests into chunked provider calls.
- **Snippet truncation:** Enforce a per-snippet char limit (e.g., 500) and a total context budget (e.g., 8k chars) before sending results to the LLM.
- **Caching:** Cache identical queries for 5–15 minutes in SQLite to reduce duplicate API calls during iterative coding tasks.
- **Lazy fetch:** Do not call `web_fetch` on every result; let the LLM decide which URLs to expand.
- **Cost display:** Show estimated query cost in the UI (Brave free tier, Tavily/Exa per-query) using the `usage_tracker` table already present for LLM calls.

---

## 6. Recommended implementation plan

1. Add `search_provider` enum and multi-key schema to `optimization_settings` / a new `search_settings` table.
2. Create `src-tauri/src/search/providers/{brave,tavily,exa,perplexity,firecrawl}.rs` adapters behind a `SearchProvider` trait.
3. Refactor `web_search` command to accept `provider` and `mode`, routing through the chain with fallback.
4. Update Settings UI to allow enabling/configuring multiple providers.
5. Add a lightweight `/status` validation command and cache layer.
6. Keep Brave MCP server untouched; the new native multi-provider search can coexist as the agent’s built-in tool.

---

## 7. Open questions for Phase 2

- Should Perplexity/Firecrawl be native providers or remain MCP-only tools?
- Do we expose provider selection in every agent turn, or rely fully on query-type routing?
- Which OS keychain/credential store should replace plain SQLite storage?
