ALTER TABLE optimization_settings ADD COLUMN cache_type_k TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE optimization_settings ADD COLUMN cache_type_v TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE optimization_settings ADD COLUMN use_fit BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE optimization_settings ADD COLUMN n_cpu_moe INTEGER;
ALTER TABLE optimization_settings ADD COLUMN ubatch_size INTEGER;
