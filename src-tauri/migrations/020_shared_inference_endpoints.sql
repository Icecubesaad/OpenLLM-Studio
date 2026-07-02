-- Shared inference endpoints configured by the team host (vLLM, SGLang, llama.cpp RPC).
CREATE TABLE IF NOT EXISTS shared_inference_endpoints (
    id TEXT PRIMARY KEY,
    backend TEXT NOT NULL DEFAULT 'llama_cpp',
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    api_key TEXT,
    health_url TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
