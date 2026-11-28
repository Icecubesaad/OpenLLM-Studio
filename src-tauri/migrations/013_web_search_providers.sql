ALTER TABLE optimization_settings ADD COLUMN web_search_provider TEXT NOT NULL DEFAULT 'brave';
ALTER TABLE optimization_settings ADD COLUMN tavily_api_key TEXT DEFAULT '';
ALTER TABLE optimization_settings ADD COLUMN tinyfish_api_key TEXT DEFAULT '';
ALTER TABLE optimization_settings ADD COLUMN firecrawl_api_key TEXT DEFAULT '';
