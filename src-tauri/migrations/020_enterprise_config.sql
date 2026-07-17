-- Enterprise configuration storage (key-value)

CREATE TABLE IF NOT EXISTS enterprise_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL,
    applied_at INTEGER NOT NULL
);
