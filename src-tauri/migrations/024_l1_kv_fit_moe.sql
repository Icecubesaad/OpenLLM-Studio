-- Version 10 is already assigned to message attachments, while older builds
-- may have added these columns through the startup schema repair. SQLite has
-- no portable `ADD COLUMN IF NOT EXISTS`, so the migration is an idempotent
-- marker and `ensure_optimization_settings_schema` performs the safe,
-- one-column-at-a-time repair for both fresh and partially upgraded databases.
SELECT 1;
