-- Team enforcement policy configuration persisted by the host and pushed to clients.

CREATE TABLE IF NOT EXISTS team_enforcement_config (
    team_id TEXT PRIMARY KEY,
    config TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
