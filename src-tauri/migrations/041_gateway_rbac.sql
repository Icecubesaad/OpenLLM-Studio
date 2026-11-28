-- CONNECT + GOVERN: private inference gateway, per-client keys, RBAC identity.
-- Idempotent: startup also creates these tables defensively from Rust.

CREATE TABLE IF NOT EXISTS gateway_client_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT '["inference:chat","models:read"]',
    token_budget INTEGER,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    rate_limit_per_min INTEGER,
    created_at TEXT NOT NULL,
    revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_hash ON gateway_client_keys(key_hash);
CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_active ON gateway_client_keys(revoked_at);

-- Single-row identity anchor. Owner email is recorded out-of-band (admin
-- command) and is never inferred from an editable local user_profile row.
CREATE TABLE IF NOT EXISTS team_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner_email TEXT NOT NULL DEFAULT '',
    enforce_sso INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO team_identity (id, owner_email, enforce_sso, updated_at)
VALUES (1, '', 0, 0);
