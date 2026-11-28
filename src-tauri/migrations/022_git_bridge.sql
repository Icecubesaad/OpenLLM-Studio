-- Git bridge settings and per-workspace remotes for team workflow integration.
CREATE TABLE IF NOT EXISTS git_bridge_settings (
    workspace_root TEXT PRIMARY KEY,
    remote_name TEXT NOT NULL DEFAULT 'origin',
    default_branch TEXT NOT NULL DEFAULT 'main',
    pr_template TEXT,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS git_bridge_remotes (
    id TEXT PRIMARY KEY,
    workspace_root TEXT NOT NULL,
    remote_name TEXT NOT NULL,
    remote_url TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(workspace_root, remote_name)
);

CREATE INDEX IF NOT EXISTS idx_git_bridge_remotes_workspace ON git_bridge_remotes(workspace_root);
