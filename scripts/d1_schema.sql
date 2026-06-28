CREATE TABLE IF NOT EXISTS models (
    model_id TEXT PRIMARY KEY,
    author TEXT,
    parameter_count REAL,
    downloads INTEGER DEFAULT 0,
    likes INTEGER DEFAULT 0,
    last_modified TEXT,
    last_seeded TEXT,
    pipeline_tag TEXT,
    license TEXT,
    tags TEXT,
    description TEXT
);

CREATE TABLE IF NOT EXISTS gguf_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    quantization TEXT,
    size_gb REAL,
    estimated_ram_gb REAL,
    FOREIGN KEY(model_id) REFERENCES models(model_id)
);

CREATE INDEX IF NOT EXISTS idx_gguf_files_model_id ON gguf_files(model_id);
CREATE INDEX IF NOT EXISTS idx_gguf_files_ram ON gguf_files(estimated_ram_gb);
CREATE INDEX IF NOT EXISTS idx_models_downloads ON models(downloads);
CREATE INDEX IF NOT EXISTS idx_models_last_modified ON models(last_modified);
