-- Extended license management for B2B tiers (Pro, Team, Enterprise)
-- Supersedes the basic licenses table (003) with tier support, seat management,
-- offline grace periods, and enterprise deployment configuration.

CREATE TABLE IF NOT EXISTS licenses_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_hash TEXT NOT NULL UNIQUE,
    tier TEXT NOT NULL CHECK(tier IN ('free', 'pro', 'team', 'enterprise')),
    email TEXT,
    license_type TEXT NOT NULL DEFAULT 'subscription',
    activated_at INTEGER NOT NULL,
    expires_at INTEGER,
    offline_until INTEGER,
    seat_limit INTEGER DEFAULT 1,
    metadata TEXT
);

CREATE INDEX IF NOT EXISTS idx_licenses_v2_key_hash ON licenses_v2(key_hash);
CREATE INDEX IF NOT EXISTS idx_licenses_v2_expires ON licenses_v2(expires_at);
