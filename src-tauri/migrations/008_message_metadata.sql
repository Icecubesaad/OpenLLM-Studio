-- Add metadata columns to messages table for enhanced chat management
-- This migration adds support for message editing, metadata tracking, and better error handling

-- Add edited_at column to track message edits
ALTER TABLE messages ADD COLUMN edited_at TEXT;

-- Add metadata JSON column for extensibility (tokens, cost, model version, etc.)
ALTER TABLE messages ADD COLUMN metadata TEXT;

-- Create index for faster message queries
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at);
