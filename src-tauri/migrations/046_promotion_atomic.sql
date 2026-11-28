-- Promotion receipt binding + atomic receipts (FINAL 12).
--
-- Idempotent: this file only creates tables/indexes that do not exist yet, so
-- it can be applied on every startup alongside 045_product_layer.sql.
--
-- SQLite has no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. Databases created
-- before this migration already have `gateway_client_keys` WITHOUT the four
-- binding columns, so they are added defensively by
-- `rbac::ensure_gateway_receipt_binding_schema` (called from this startup path
-- and from `open_governance_db`) after inspecting PRAGMA table_info. New
-- databases get the columns directly from the CREATE TABLE below.

CREATE TABLE IF NOT EXISTS gateway_client_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT '["inference:chat","models:read"]',
    token_budget INTEGER,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    rate_limit_per_min INTEGER,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    -- Promotion / approval binding. All optional: legacy callers omit them and
    -- no receipt is emitted for an unbound key.
    intake_id TEXT,
    approval_json TEXT,
    namespace TEXT,
    retention_days INTEGER
);

CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_hash ON gateway_client_keys(key_hash);
CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_active ON gateway_client_keys(revoked_at);
