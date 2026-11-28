-- Per-member usage tracking for billing and analytics
-- Records every chat completion, agent turn, and MCP call

CREATE TABLE IF NOT EXISTS usage_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    session_id TEXT,
    event_type TEXT NOT NULL,
    model_name TEXT,
    provider TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    cost_cents REAL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_metrics(user_id);
CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_metrics(model_name);
CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_metrics(created_at);
CREATE INDEX IF NOT EXISTS idx_usage_event ON usage_metrics(event_type);
