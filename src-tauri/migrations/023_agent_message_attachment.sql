-- Add attachment metadata to agent messages so attached-file previews
-- persist across reloads, mirroring the chat `messages` table.
ALTER TABLE agent_messages ADD COLUMN attachment_name TEXT;
