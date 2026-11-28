ALTER TABLE optimization_settings ADD COLUMN speculative_decoding BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE optimization_settings ADD COLUMN prompt_caching BOOLEAN NOT NULL DEFAULT 1;
