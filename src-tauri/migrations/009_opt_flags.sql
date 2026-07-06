ALTER TABLE optimization_settings ADD COLUMN speculative_decoding BOOLEAN NOT NULL DEFAULT 1;
ALTER TABLE optimization_settings ADD COLUMN prompt_caching BOOLEAN NOT NULL DEFAULT 1;
