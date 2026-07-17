// Type definitions matching Rust structs exactly

export interface Model {
  name: string;
  size: number;
  modified_at: string;
  source?: string;
}

export interface ExternalModelPath {
  id: number;
  path: string;
  label?: string;
  created_at: string;
  model_count: number;
}

export interface Conversation {
  id: string;
  model_name: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  created_at: string;
  attachmentName?: string;
}

export interface ChatMessage {
  role: string;
  content: string;
}

export interface DownloadProgress {
  model_name: string;
  status: string;
  completed?: number;
  total?: number;
}

export interface OllamaVersion {
  version: string;
}

export interface LoadedModel {
  name: string;
  size: number;
}

export interface CuratedModel {
  name: string;
  displayName: string;
  description: string;
  size: string;
  parameters: string;
}

// Hardware detection types
export interface GpuDevice {
  name: string;
  backend: 'nvidia' | 'amd' | 'intel' | 'apple_metal' | 'cpu_only';
  vram_gb: number;
  is_shared_memory: boolean;
}

export interface HardwareInfo {
  gpu_name: string;
  gpu_backend: 'nvidia' | 'amd' | 'intel' | 'apple_metal' | 'cpu_only';
  vram_gb: number;
  ram_gb: number;
  cpu_cores: number;
  os?: string;
  cpu_name?: string;
  cpu_vendor?: string;
  available_ram_gb?: number;
  usable_ram_gb?: number;
  usable_vram_gb?: number;
  disk_space_gb?: number;
  is_shared_memory?: boolean;
  selected_gpu_name?: string;
  available_gpus?: GpuDevice[];
}

// HuggingFace types
export interface HfModel {
  id: string;
  downloads: number;
  likes: number;
  last_modified: string;
  tags: string[];
}

export interface HfModelDetails {
  id: string;
  author: string | null;
  description: string | null;
  downloads: number;
  likes: number;
  last_modified: string;
  tags: string[];
  pipeline_tag: string | null;
  license: string | null;
}

export interface HfModelFile {
  filename: string;
  size: number;
  quantization: string | null;
  estimated_ram_gb: number;
}

export interface HfDownloadProgress {
  model_name: string;
  repo_id?: string;
  filename: string;
  bytes_downloaded: number;
  total_bytes: number;
  speed_mbps: number;
  percentage: number;
  eta_seconds: number | null;
  status?: string; // Optional status message for post-download steps
}

export interface HfDownloadStatus {
  model_name: string;
  status: string;
}

// Optimization types
export interface OptimizationSettings {
  num_ctx: number;
  num_gpu: number;
  num_batch: number;
  num_thread: number;
  flash_attention: boolean;
  speculative_decoding: boolean;
  prompt_caching: boolean;
  recommended_quantization: string;
  selected_gpu_name?: string | null;
  gpu_mode: string; // "balanced" or "gpu_intensive"
  model_download_path?: string | null;
  web_search_provider: string;
  brave_api_key?: string | null;
  tavily_api_key?: string | null;
  tinyfish_api_key?: string | null;
  firecrawl_api_key?: string | null;
  // L1.2: user-selectable KV cache precision ("auto" | "f16" | "q8_0" | "q4_0")
  cache_type_k: string;
  cache_type_v: string;
  // L1.1: --fit automatic VRAM placement (experimental)
  use_fit: boolean;
  // L1.3: --n-cpu-moe (keep MoE experts on CPU); null = default
  n_cpu_moe?: number | null;
  // L1.5: -ub micro-batch size; null = binary default
  ubatch_size?: number | null;
}

export interface InferenceMetrics {
  prompt_tokens: number;
  eval_tokens: number;
  total_duration_ms: number;
  tokens_per_second: number;
  prompt_tokens_per_second: number;
  eval_duration_ms: number;
}

export interface ChatOptions {
  temperature?: number;
  num_predict?: number;
  num_ctx?: number;
  num_gpu?: number;
  num_batch?: number;
  num_thread?: number;
}
