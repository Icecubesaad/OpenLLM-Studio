-- PROVE pillar: tamper-evident Action Receipt ledger.
--
-- Additive upgrade to audit_events. All original columns and their behaviour
-- are preserved; receipt columns are nullable so pre-existing rows remain
-- valid and continue to verify with their legacy SHA-256 hash.
--
-- SQLite has no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, so the seven
-- additive columns are installed idempotently by the PRAGMA-based upgrade in
-- `feature_migrations::upgrade_audit_table_to_full` (also mirrored by
-- `audit_logger::ensure_table`, which runs on every query and insert). The
-- startup coordinator applies that upgrade before any legacy merge, so this
-- migration is only the canonical DDL for fresh databases plus the new
-- indexes.

CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    user_id TEXT,
    session_id TEXT,
    conversation_id TEXT,
    details TEXT NOT NULL,
    ip_address TEXT,
    timestamp TEXT NOT NULL,
    integrity_hash TEXT,
    prev_hash TEXT,
    receipt_sig TEXT,
    chain_index INTEGER,
    correlation_id TEXT,
    actor_id TEXT,
    tool_name TEXT,
    decision TEXT,
    -- Legacy compatibility column; present in db.rs and audit_logger::ensure_table.
    immutable INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_audit_chain_index ON audit_events(chain_index);
-- A chain index is a sequence number: two receipts must never share one.
-- Databases written by older builds can contain duplicates from the
-- MAX(chain_index)+1 race; keep the oldest row and invalidate the duplicates
-- by clearing their index so the UNIQUE index can be installed safely.
UPDATE audit_events
   SET chain_index = NULL
 WHERE chain_index IS NOT NULL
   AND id NOT IN (SELECT MIN(id) FROM audit_events WHERE chain_index IS NOT NULL GROUP BY chain_index);
-- NULLs (pre-receipt / invalidated legacy rows) are excluded by SQLite's UNIQUE semantics.
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_chain_index
    ON audit_events(chain_index) WHERE chain_index IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_correlation ON audit_events(correlation_id);
CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_events(severity);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_conversation ON audit_events(conversation_id);
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_events(timestamp);
