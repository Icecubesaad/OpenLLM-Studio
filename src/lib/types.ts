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
  /** When true, request that the backend distribute inference across the cluster. */
  cluster?: boolean;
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

export interface GitBridgeSettings {
  workspace_root: string;
  remote_name: string;
  default_branch: string;
  pr_template?: string;
  updated_at: number;
}

export interface GitBridgeRemote {
  id: string;
  workspace_root: string;
  remote_name: string;
  remote_url: string;
  created_at: number;
  updated_at: number;
}

export interface GitBranchRequest {
  workspace_root: string;
  branch_name: string;
  base_branch?: string;
}

export interface GitCommitRequest {
  workspace_root: string;
  message: string;
  files?: string[];
}

export interface GitPushRequest {
  workspace_root: string;
  remote_name?: string;
  branch_name: string;
}

export interface GitPullRequest {
  workspace_root: string;
  remote_name?: string;
  branch_name?: string;
}

export interface CreatePrRequest {
  workspace_root: string;
  title: string;
  body?: string;
  head_branch: string;
  base_branch?: string;
}

export interface TeamUsageRow {
  period: string;
  user_id: string;
  model_name: string;
  provider?: string;
  completions: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_cents: number;
  updated_at: string;
}

export interface TeamUsageReport {
  period: string;
  rows: TeamUsageRow[];
  total_completions: number;
  total_tokens: number;
  total_cost_cents: number;
}

export interface DataResidencyConfig {
  data_region: string;
  residency_requirement: string;
  offline_mode: boolean;
  air_gapped: boolean;
  updated_at: number;
}

export interface EvidenceArtifact {
  id: string;
  control: string;
  title: string;
  generated_at: string;
  format: string;
  payload: string;
}

export interface Soc2EvidencePackage {
  generated_at: string;
  organization: string | null;
  period_start: string;
  period_end: string;
  sha256: string;
  artifacts: EvidenceArtifact[];
}

export interface UsageStats {
  total_completions: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_duration_ms: number;
  total_cost_cents: number;
}

export interface UsageByMember {
  user_id: string;
  completions: number;
  total_tokens: number;
  total_cost_cents: number;
  last_active?: string;
}

export interface UsageByModel {
  model_name: string;
  completions: number;
  total_tokens: number;
  total_cost_cents: number;
}

export interface TeamBillingStats {
  period: string;
  seats: number;
  active_users: number;
  total_completions: number;
  total_tokens: number;
  estimated_cost_cents: number;
  seat_cost_cents: number;
  total_due_cents: number;
  by_member: UsageByMember[];
  by_model: UsageByModel[];
}

export type TeamRole = 'admin' | 'member' | 'viewer';

export interface TeamMember {
  id: string;
  email: string;
  name: string;
  role: TeamRole;
  status: string;
  invited_by?: string;
  joined_at?: number;
}

export interface SeatInvite {
  id: string;
  email: string;
  role: TeamRole;
  token: string;
  invited_by?: string;
  expires_at: number;
  created_at: number;
}

export interface InviteMemberRequest {
  email: string;
  name?: string;
  role: TeamRole;
}

export interface UpdateRoleRequest {
  member_id: string;
  role: TeamRole;
}

// Cluster Mode types
export type ClusterGpuBackend = 'nvidia' | 'amd' | 'intel' | 'apple_metal' | 'cpu_only';
export type ClusterNodeStatus = 'online' | 'offline' | 'busy' | 'unknown';

export interface ClusterWorker {
  id: string;
  host: string;
  port: number;
  os: string;
  gpuBackend: ClusterGpuBackend;
  vramTotalGb: number;
  vramFreeGb: number;
  status: ClusterNodeStatus;
  loadedModels: string[];
}

export interface AddWorkerRequest {
  id: string;
  host: string;
  port: number;
  os: string;
  gpuBackend: ClusterGpuBackend;
  vramTotalGb: number;
  vramFreeGb: number;
  loadedModels?: string[];
}

export interface WorkerAddResponse {
  worker: ClusterWorker;
  authToken: string;
}

export interface ClusterStatus {
  enabled: boolean;
  workerCount: number;
}

export interface ClusterMetrics {
  timestamp: string;
  tokensPerSecond: number;
  vramTotalGb: number;
  vramFreeGb: number;
  queueDepth: number;
  prefixCacheHitRate: number;
}

export interface ClusterTlsState {
  enabled: boolean;
  certFingerprint: string;
  certExpiresAt?: string;
  rotationInProgress: boolean;
}

export type ClusterAuditEventLevel = 'info' | 'warn' | 'error';

export interface ClusterAuditEvent {
  id: number;
  timestamp: string;
  level: ClusterAuditEventLevel;
  message: string;
  actor?: string | null;
}

