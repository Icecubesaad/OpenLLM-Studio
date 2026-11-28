-- Immutable audit event log for compliance (HIPAA, GDPR, SOC 2).
-- Every agent action, tool call, file operation, model load, and MCP start is logged here.
-- Rows are append-only and carry an integrity hash for tamper-evidence.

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
    integrity_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_events(severity);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_conversation ON audit_events(conversation_id);
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_events(timestamp);
