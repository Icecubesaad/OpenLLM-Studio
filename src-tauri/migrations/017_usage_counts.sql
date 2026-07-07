-- Usage counters for free tier metering
-- Tracks per-feature usage by month for enforcing free tier limits
-- (e.g. 3 agent sessions/month, 2 active MCP servers)

CREATE TABLE IF NOT EXISTS usage_counts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feature TEXT NOT NULL,
    period_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    UNIQUE(feature, period_start)
);

CREATE INDEX IF NOT EXISTS idx_usage_lookup ON usage_counts(feature, period_start);
