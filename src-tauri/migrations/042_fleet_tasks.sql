-- Fleet background task queue
CREATE TABLE IF NOT EXISTS fleet_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    assigned_node TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    result TEXT,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    -- Optional caller-supplied key: retries of the same logical task return
    -- the original row instead of creating a duplicate. Uniqueness is added
    -- by an index so ALTER TABLE upgrades of older tables work as well.
    idempotency_key TEXT,
    -- RFC 3339 timestamp after which a running lease may be reclaimed.
    lease_until TEXT,
    -- Member identity that claimed the task (ownership checks); cleared on requeue.
    claimed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_fleet_tasks_status ON fleet_tasks(status, created_at);
CREATE INDEX IF NOT EXISTS idx_fleet_tasks_lease ON fleet_tasks(status, lease_until);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fleet_tasks_idempotency
    ON fleet_tasks(idempotency_key);
