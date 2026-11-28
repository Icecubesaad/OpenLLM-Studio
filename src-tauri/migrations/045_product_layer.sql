-- Product layer: intake / SLA state machine, JIT + access reviews + NHI
-- inventory, deployment bundles, and scheduled evidence export/retention.
--
-- Idempotent: every statement uses IF NOT EXISTS so this file can be applied on
-- startup, from feature migrations, or defensively by each owning module.
-- No secret values are stored anywhere in these tables.

-- E2: use-case intake + risk tier + SLA state machine.
CREATE TABLE IF NOT EXISTS use_cases (
    id              TEXT PRIMARY KEY,
    owner           TEXT NOT NULL,
    use_case        TEXT NOT NULL,
    data_class      TEXT NOT NULL,
    traffic         TEXT NOT NULL,
    model_preference TEXT NOT NULL,
    baseline_json   TEXT NOT NULL DEFAULT '{}',
    tier            TEXT,
    status          TEXT NOT NULL DEFAULT 'submitted',
    decision_reason TEXT,
    review_json     TEXT,
    sla_due_at      TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_use_cases_status ON use_cases(status, created_at);
CREATE INDEX IF NOT EXISTS idx_use_cases_owner ON use_cases(owner);

-- E9: JIT elevation requests. `requester` is the authoritative actor resolved
-- from the signed licence / validated identity, never a renderer claim.
CREATE TABLE IF NOT EXISTS jit_requests (
    id              TEXT PRIMARY KEY,
    resource        TEXT NOT NULL,
    reason          TEXT NOT NULL,
    requester       TEXT NOT NULL,
    approver        TEXT,
    duration_minutes INTEGER NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    created_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    decided_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_jit_requests_status ON jit_requests(status, expires_at);

-- 21-day access-review campaigns and their recorded votes.
CREATE TABLE IF NOT EXISTS access_reviews (
    id            TEXT PRIMARY KEY,
    campaign_name TEXT NOT NULL,
    created_by    TEXT NOT NULL,
    due_at        TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'open',
    created_at    TEXT NOT NULL,
    completed_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_access_reviews_status ON access_reviews(status, due_at);

CREATE TABLE IF NOT EXISTS access_review_votes (
    id         TEXT PRIMARY KEY,
    review_id  TEXT NOT NULL,
    reviewer   TEXT NOT NULL,
    decision   TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (review_id, reviewer)
);
CREATE INDEX IF NOT EXISTS idx_access_review_votes_review ON access_review_votes(review_id);
-- Databases created before the one-vote-per-reviewer rule may already hold
-- duplicates. Keep the earliest row so a repeated vote can never inflate the
-- approval COUNT used by auto-revoke, then enforce the rule with an index that
-- is also applied to those existing databases.
DELETE FROM access_review_votes
 WHERE id NOT IN (
     SELECT MIN(id) FROM access_review_votes GROUP BY review_id, reviewer
 );
CREATE UNIQUE INDEX IF NOT EXISTS idx_access_review_votes_reviewer_unique
    ON access_review_votes(review_id, reviewer);

-- Non-human identity (NHI) / agent inventory.
CREATE TABLE IF NOT EXISTS nhi_assets (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    owner       TEXT NOT NULL,
    purpose     TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active',
    created_at  TEXT NOT NULL,
    revoked_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_nhi_assets_status ON nhi_assets(status, expires_at);

-- E8: scheduled evidence export and audit retention. Schedules record intent
-- only — this app never delivers evidence over the network on its own.
CREATE TABLE IF NOT EXISTS evidence_export_schedules (
    id             TEXT PRIMARY KEY,
    format         TEXT NOT NULL,
    interval_hours INTEGER NOT NULL,
    recipient      TEXT NOT NULL,
    enabled        INTEGER NOT NULL DEFAULT 1,
    created_by     TEXT NOT NULL,
    created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evidence_export_schedules_created
    ON evidence_export_schedules(created_at);

CREATE TABLE IF NOT EXISTS evidence_retention_policy (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    months     INTEGER NOT NULL DEFAULT 6,
    legal_hold INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
);
