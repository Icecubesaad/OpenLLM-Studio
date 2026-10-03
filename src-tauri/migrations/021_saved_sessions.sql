-- Full agent session snapshots for save/resume across app restarts.
CREATE TABLE IF NOT EXISTS saved_sessions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    title TEXT NOT NULL,
    model_name TEXT NOT NULL,
    workspace_root TEXT NOT NULL,
    checkpoint_ref TEXT,
    messages_json TEXT NOT NULL,
    tool_calls_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_saved_sessions_workspace ON saved_sessions(workspace_root);
CREATE INDEX IF NOT EXISTS idx_saved_sessions_session_id ON saved_sessions(session_id);
