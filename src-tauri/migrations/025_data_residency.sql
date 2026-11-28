-- Data residency and offline/air-gapped appliance settings.
CREATE TABLE IF NOT EXISTS data_residency_config (
    id INTEGER PRIMARY KEY,
    data_region TEXT NOT NULL DEFAULT 'us-east',
    residency_requirement TEXT NOT NULL DEFAULT 'none',
    offline_mode INTEGER NOT NULL DEFAULT 0,
    air_gapped INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
