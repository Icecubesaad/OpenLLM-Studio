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

// Semantic search types
export interface SemanticSearchResult {
  file_path: string;
  start_line: number;
  end_line: number;
  content: string;
  score: number;
}

export interface IndexingStats {
  files_indexed: number;
  chunks_indexed: number;
  chunks_deleted: number;
  errors: string[];
}

export type InferenceBackend = 'llama_cpp' | 'vllm' | 'sglang';

export interface SharedInferenceEndpoint {
  id: string;
  backend: InferenceBackend;
  name: string;
  base_url: string;
  model: string;
  api_key?: string;
  health_url?: string;
  created_at: number;
  updated_at: number;
}

export interface TeamEnforcementConfig {
  force_local_only: boolean;
  enforce_shared_model_host: boolean;
  shared_model_host_url?: string;
  allowed_models?: string[];
  blocked_cloud_providers?: string[];
  endpoint_id?: string;
  endpoint?: SharedInferenceEndpoint;
  updated_at: number;
}

// Agent session save/resume types
export interface AgentSession {
  id: string;
  title: string;
  model_name: string;
  workspace_root: string;
  created_at: string;
  updated_at: string;
}

export interface AgentMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_calls_json?: string;
  created_at: string;
}

export interface SavedAgentSession {
  id: string;
  session_id: string;
  title: string;
  model_name: string;
  workspace_root: string;
  checkpoint_ref?: string;
  messages: AgentMessageRow[];
  tool_calls: unknown[];
  metadata: Record<string, unknown>;
  created_at: number;
  updated_at: number;
}
