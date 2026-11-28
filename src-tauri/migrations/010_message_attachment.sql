-- Add attachment metadata to messages so file previews persist across reloads.
ALTER TABLE messages ADD COLUMN attachment_name TEXT;
