-- RBAC seat invites and idempotent team_members columns.
CREATE TABLE IF NOT EXISTS seat_invites (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'member',
    token TEXT NOT NULL UNIQUE,
    invited_by TEXT,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seat_invites_token ON seat_invites(token);
CREATE INDEX IF NOT EXISTS idx_seat_invites_email ON seat_invites(email);
