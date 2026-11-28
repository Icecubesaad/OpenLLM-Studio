-- Add gpu_mode column to optimization_settings
-- Values: 'balanced' (current behavior) or 'gpu_intensive' (maximize GPU offload)
ALTER TABLE optimization_settings ADD COLUMN gpu_mode TEXT NOT NULL DEFAULT 'balanced';
