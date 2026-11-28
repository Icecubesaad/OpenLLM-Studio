-- Semantic search tables for vector-based code search.
-- Stores code chunks and their embeddings for a workspace, along with
-- per-workspace configuration for the embedding model.

CREATE TABLE IF NOT EXISTS code_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_path TEXT NOT NULL,
    file_path TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    embedding BLOB,
    updated_at INTEGER NOT NULL,
    UNIQUE(workspace_path, file_path, start_line)
);

CREATE INDEX IF NOT EXISTS idx_code_chunks_lookup ON code_chunks(workspace_path, file_path);

CREATE TABLE IF NOT EXISTS semantic_search_config (
    workspace_path TEXT PRIMARY KEY,
    embedding_model_id TEXT NOT NULL,
    last_indexed_at INTEGER
);
