-- P1 security hardening: persist SSO configuration across restarts.
-- Idempotent: sso.rs also creates this table defensively on first use.

CREATE TABLE IF NOT EXISTS sso_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    config_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
