-- Pre-aggregated team usage rollups for fast billing reports.
CREATE TABLE IF NOT EXISTS team_usage_rollup (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,
    user_id TEXT NOT NULL,
    model_name TEXT NOT NULL,
    provider TEXT,
    completions INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    cost_cents REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(period, user_id, model_name, provider)
);

CREATE INDEX IF NOT EXISTS idx_team_usage_rollup_period ON team_usage_rollup(period);
CREATE INDEX IF NOT EXISTS idx_team_usage_rollup_user ON team_usage_rollup(user_id);
