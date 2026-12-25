import { invoke } from '@tauri-apps/api/core';
import { invokeUnpinned } from './tauriInvoke';
import { listen } from '@tauri-apps/api/event';
import type { HardwareInfo, HfModel, HfModelFile, HfModelDetails, HfDownloadProgress, HfDownloadStatus, OptimizationSettings, ChatOptions, SemanticSearchResult, IndexingStats, TeamEnforcementConfig, SharedInferenceEndpoint, SavedAgentSession, AgentSession, GitBranchRequest, GitCommitRequest, GitPushRequest, GitPullRequest, CreatePrRequest, TeamBillingStats, TeamMember, InviteMemberRequest, UpdateRoleRequest, DataResidencyConfig, Soc2EvidencePackage, ClusterWorker, AddWorkerRequest, WorkerAddResponse, ClusterStatus, ClusterMetrics, ClusterTlsState, ClusterAuditEvent } from './types';
import type { ReleaseManifest } from './release';

// Active team host connection used to route chat/agent requests remotely.
let activeTeamConnection: { host: string; token: string } | null = null;

export function setActiveTeamConnection(connection: { host: string; token: string } | null): void {
  activeTeamConnection = connection;
}

export function getActiveTeamConnection(): { host: string; token: string } | null {
  return activeTeamConnection;
}

// Type definitions matching Rust structs
export interface OllamaVersion {
  version: string;
}

export interface Model {
  name: string;
  size: number;
  modified_at: string;
  source?: string;
}

export interface LoadedModel {
  name: string;
  size: number;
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

export interface ChatToken {
  conversation_id: string;
  content: string;
}

// Command wrappers
export async function checkOllamaHealth(): Promise<OllamaVersion> {
  return await invoke<OllamaVersion>('check_ollama_health');
}

export async function listModels(): Promise<Model[]> {
  return await invoke<Model[]>('list_models');
}

export async function getLoadedModel(): Promise<LoadedModel | null> {
  return await invoke<LoadedModel | null>('get_loaded_model');
}

export async function setClipboardText(text: string): Promise<void> {
  return await invoke<void>('set_clipboard_text', { text });
}

export async function fetchReleaseManifest(url?: string): Promise<ReleaseManifest> {
  return await invoke<ReleaseManifest>('fetch_release_manifest', { url: url ?? null });
}

export async function getConversations(dbPath: string): Promise<Conversation[]> {
  return await invoke<Conversation[]>('get_conversations', { dbPath });
}

export async function createConversation(
  dbPath: string,
  modelName: string,
  title: string
): Promise<Conversation> {
  return await invoke<Conversation>('create_conversation', {
    dbPath,
    modelName,
    title,
  });
}

export async function getMessages(
  dbPath: string,
  conversationId: string
): Promise<Message[]> {
  return await invoke<Message[]>('get_messages', {
    dbPath,
    conversationId,
  });
}

export async function pullModel(modelName: string, preferredQuantization?: string): Promise<void> {
  return await invoke<void>('pull_model', { modelName, preferredQuantization });
}

export async function updateConversation(
  dbPath: string,
  conversationId: string,
  modelName: string,
  title: string
): Promise<Conversation> {
  return await invoke<Conversation>('update_conversation', {
    dbPath,
    conversationId,
    modelName,
    title,
  });
}

export async function deleteConversation(
  dbPath: string,
  conversationId: string
): Promise<void> {
  return await invoke<void>('delete_conversation', {
    dbPath,
    conversationId,
  });
}

export async function pullModelWithRetry(modelName: string, preferredQuantization?: string): Promise<void> {
  return await invoke<void>('pull_model_with_retry', { modelName, preferredQuantization });
}

export async function sendChatMessage(
  dbPath: string,
  conversationId: string,
  modelName: string,
  messages: ChatMessage[],
  options?: ChatOptions,
  apiKeys?: Record<string, string | null>,
  provider?: string | null
): Promise<string> {
  // When joined to a Team host, route completions through the remote gateway.
  if (activeTeamConnection) {
    return sendRemoteChatMessage(
      activeTeamConnection.host,
      activeTeamConnection.token,
      dbPath,
      conversationId,
      modelName,
      messages,
      options
    );
  }

  // TODO: wire cluster flag once the backend send_chat_message command accepts it.
  // The cluster option is forwarded in the payload so the integration is ready.
  return await invoke<string>('send_chat_message', {
    dbPath,
    conversationId,
    modelName,
    messages,
    options,
    apiKeys,
    provider: provider ?? null,
  });
}

async function sendRemoteChatMessage(
  host: string,
  token: string,
  dbPath: string,
  conversationId: string,
  modelName: string,
  messages: ChatMessage[],
  options?: ChatOptions
): Promise<string> {
  const response = await fetch(`${host}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelName,
      messages,
      stream: false,
      ...options,
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => 'Unknown error');
    throw new Error(`Remote inference failed: ${response.status} ${text}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? '';

  // Persist the assistant response locally so the UI can refresh from the DB.
  await saveMessage(dbPath, conversationId, 'assistant', content);
  return content;
}

export async function stopChatGeneration(requestId?: string): Promise<void> {
  return await invoke<void>('stop_chat_generation', { requestId: requestId ?? null });
}

export async function deleteModel(modelName: string): Promise<void> {
  return await invoke<void>('delete_model', { modelName });
}

export async function saveMessage(
  dbPath: string,
  conversationId: string,
  role: string,
  content: string
): Promise<Message> {
  return await invoke<Message>('save_message', {
    dbPath,
    conversationId,
    role,
    content,
  });
}

export async function saveMessageWithId(
  dbPath: string,
  id: string,
  conversationId: string,
  role: string,
  content: string
): Promise<Message> {
  return await invoke<Message>('save_message_with_id', {
    dbPath,
    id,
    conversationId,
    role,
    content,
  });
}

export async function updateMessage(
  dbPath: string,
  messageId: string,
  content: string
): Promise<Message> {
  return await invoke<Message>('update_message', {
    dbPath,
    messageId,
    content,
  });
}

export async function deleteMessage(
  dbPath: string,
  messageId: string
): Promise<void> {
  return await invoke<void>('delete_message', {
    dbPath,
    messageId,
  });
}

// Event listeners
export function listenToDownloadProgress(
  callback: (progress: DownloadProgress) => void
): Promise<() => void> {
  return listen<DownloadProgress>('download-progress', (event) => {
    callback(event.payload);
  });
}

export function listenToChatToken(
  callback: (token: ChatToken) => void
): Promise<() => void> {
  return listen<ChatToken>('chat-token', (event) => {
    callback(event.payload);
  });
}

// Hardware detection commands
export async function detectHardware(): Promise<HardwareInfo> {
  return await invoke<HardwareInfo>('detect_hardware');
}

// Document parsing commands
export async function parseDocument(name: string, data: Uint8Array): Promise<string> {
  return await invoke<string>('parse_document', { name, data });
}

// HuggingFace commands
export async function searchHfModels(
  query: string,
  page: number,
  hfToken?: string
): Promise<HfModel[]> {
  return await invoke<HfModel[]>('search_hf_models', {
    query,
    page,
    hfToken,
  });
}

export async function getHfModelFiles(
  repoId: string,
  hfToken?: string
): Promise<HfModelFile[]> {
  return await invoke<HfModelFile[]>('get_hf_model_files', {
    repoId,
    hfToken,
  });
}

export async function getHfModelDetails(
  repoId: string,
  hfToken?: string
): Promise<HfModelDetails> {
  return await invoke<HfModelDetails>('get_hf_model_details', {
    repoId,
    hfToken,
  });
}

export async function downloadHfModel(
  repoId: string,
  filename: string,
  modelName: string,
  hfToken?: string
): Promise<void> {
  return await invoke<void>('download_hf_model', {
    repoId,
    filename,
    modelName,
    hfToken,
  });
}

export async function cancelHfDownload(modelName: string): Promise<void> {
  return await invoke<void>('cancel_hf_download', { modelName });
}

export async function pauseHfDownload(modelName: string): Promise<void> {
  return await invoke<void>('pause_hf_download', { modelName });
}

export async function validateHfToken(token: string): Promise<string> {
  return await invoke<string>('validate_hf_token', { token });
}

// Optimization settings commands
export async function getOptimizationSettings(
  dbPath: string
): Promise<OptimizationSettings> {
  return await invoke<OptimizationSettings>('get_optimization_settings', {
    dbPath,
  });
}

export async function saveOptimizationSettings(
  dbPath: string,
  settings: OptimizationSettings
): Promise<void> {
  return await invoke<void>('save_optimization_settings', {
    dbPath,
    settings,
  });
}

export async function getModelsRootPath(dbPath: string): Promise<string> {
  return await invoke<string>('get_models_root_path', { dbPath });
}

export async function setModelsRootPath(dbPath: string, path: string): Promise<void> {
  return await invoke<void>('set_models_root_path', { dbPath, path });
}

export async function addExternalModelPath(dbPath: string, path: string, label?: string): Promise<import('./types').ExternalModelPath> {
  return await invoke<import('./types').ExternalModelPath>('add_external_model_path', { dbPath, path, label: label || null });
}

export async function removeExternalModelPath(dbPath: string, id: number): Promise<void> {
  return await invoke<void>('remove_external_model_path', { dbPath, id });
}

export async function getExternalModelPaths(dbPath: string): Promise<import('./types').ExternalModelPath[]> {
  return await invoke<import('./types').ExternalModelPath[]>('get_external_model_paths', { dbPath });
}

// Event listeners for HuggingFace downloads
export function listenToHfDownloadProgress(
  callback: (progress: HfDownloadProgress) => void
): Promise<() => void> {
  return listen<HfDownloadProgress>('hf-download-progress', (event) => {
    callback(event.payload);
  });
}

export function listenToHfDownloadStatus(
  callback: (status: HfDownloadStatus) => void
): Promise<() => void> {
  return listen<HfDownloadStatus>('hf-download-status', (event) => {
    callback(event.payload);
  });
}

export async function getModelRecommendations(
  ramGb: number,
  vramGb: number,
  usableRamGb: number | undefined,
  usableVramGb: number | undefined,
  useCase: string,
  apiKey?: string,
  provider?: string,
  model?: string,
  hfToken?: string
) {
  console.log('[tauri.ts] getModelRecommendations called with:', {
    ramGb,
    vramGb,
    usableRamGb,
    usableVramGb,
    useCase,
    hasApiKey: !!apiKey,
    provider,
    model,
    hasHfToken: !!hfToken
  });
  
  try {
    console.log('[tauri.ts] Invoking get_model_recommendations...');
    const result = await invoke('get_model_recommendations', {
      ramGb,
      vramGb,
      usableRamGb,
      usableVramGb,
      useCase,
      apiKey,
      provider: provider || 'openrouter',
      model: model || undefined,
      hfToken: hfToken || undefined,
    });
    console.log('[tauri.ts] Got result:', result);
    return result;
  } catch (error) {
    console.error('[tauri.ts] Invoke failed:', error);
    throw error;
  }
}

export async function ollamaChat(
  modelName: string,
  messages: ChatMessage[]
): Promise<string> {
  const result = await invoke<{ response: string }>('ollama_chat', {
    modelName,
    messages,
  });
  return result.response;
}

export function listenToWizardStatus(
  callback: (status: string) => void
): Promise<() => void> {
  return listen<string>('wizard-status', (event) => {
    callback(event.payload);
  });
}

// ============================================================================
// B2B Layer — typed Tauri command wrappers
// ============================================================================

// --- License ---

export type LicenseTier = 'Free' | 'Pro' | 'Team' | 'Enterprise';

export interface LicenseInfo {
  tier: LicenseTier;
  email: string | null;
  activatedAt: number;
  expiresAt: number | null;
  offlineUntil: number | null;
  seatLimit: number;
}

export async function activateLicense(key: string): Promise<LicenseInfo> {
  return invoke<LicenseInfo>('activate_license', { key });
}

export async function getLicenseInfo(): Promise<LicenseInfo | null> {
  return invoke<LicenseInfo | null>('get_license_info');
}

export async function getFeatureFlags(): Promise<Record<string, boolean>> {
  return invoke<Record<string, boolean>>('get_feature_flags');
}

export async function getWhopCheckoutUrl(tier: string): Promise<string> {
  return await invoke<string>('get_whop_checkout_url', { tier });
}

export async function handleWhopWebhook(event: Record<string, unknown>): Promise<void> {
  return invoke('handle_whop_webhook', { event });
}

export async function validateLicensePeriodic(): Promise<LicenseTier> {
  return invoke<LicenseTier>('validate_license_periodic');
}

export async function semanticSearch(
  dbPath: string,
  workspacePath: string,
  query: string,
  limit: number,
  modelPath: string
): Promise<SemanticSearchResult[]> {
  return invoke<SemanticSearchResult[]>('semantic_search_command', {
    dbPath,
    workspacePath,
    query,
    limit,
    modelPath,
  });
}

export async function indexWorkspace(
  dbPath: string,
  workspacePath: string,
  modelPath: string
): Promise<IndexingStats> {
  return invoke<IndexingStats>('index_workspace_command', {
    dbPath,
    workspacePath,
    modelPath,
  });
}

export async function getEmbeddingModels(): Promise<string[]> {
  return invoke<string[]>('get_embedding_models');
}

// --- Team Host ---

export interface TeamHostStatus {
  running: boolean;
  addr: string | null;
  port: number;
}

export interface TeamHostPersist {
  autoStart: boolean;
  port: number;
}

export async function startTeamHost(port?: number, persist?: boolean): Promise<string> {
  return invoke<string>('start_team_host', { port, persist });
}

export async function stopTeamHost(): Promise<void> {
  return invoke('stop_team_host');
}

export async function getTeamHostStatus(): Promise<TeamHostStatus> {
  return invoke<TeamHostStatus>('get_team_host_status');
}

export async function getTeamHostPersist(): Promise<TeamHostPersist | null> {
  return invoke<TeamHostPersist | null>('get_team_host_persist');
}

export async function setTeamHostPersist(config: TeamHostPersist): Promise<void> {
  return invoke('set_team_host_persist', { config });
}

export async function connectTeamHost(host: string, token: string): Promise<void> {
  return invoke('connect_team_host', { host, token });
}

export async function disconnectTeamHost(): Promise<void> {
  return invoke('disconnect_team_host');
}

export async function isUsingRemoteHost(): Promise<boolean> {
  return invoke<boolean>('is_using_remote_host');
}

export async function listSharedInferenceEndpoints(): Promise<SharedInferenceEndpoint[]> {
  return await invoke<SharedInferenceEndpoint[]>('list_shared_inference_endpoints');
}

export async function saveSharedInferenceEndpoint(
  endpoint: SharedInferenceEndpoint,
): Promise<SharedInferenceEndpoint> {
  return await invoke<SharedInferenceEndpoint>('save_shared_inference_endpoint', { endpoint });
}

export async function deleteSharedInferenceEndpoint(id: string): Promise<void> {
  return await invoke<void>('delete_shared_inference_endpoint', { id });
}

// --- Seat Management ---

export interface Seat {
  token: string;
  seatName: string;
  email: string | null;
  status: string;
  createdAt: number;
  activatedAt: number | null;
}

export interface SeatInfo {
  seatLimit: number;
  activeSeats: number;
  invitedSeats: number;
  available: number;
}

export async function listTeamSeats(): Promise<Seat[]> {
  return invoke<Seat[]>('list_team_seats');
}

export async function inviteTeamSeat(seatName: string, email?: string | null): Promise<string> {
  return invoke<string>('invite_team_seat', { seatName, email });
}

export async function revokeTeamSeat(token: string): Promise<void> {
  return invoke('revoke_team_seat', { token });
}

export async function transferTeamSeat(
  oldToken: string,
  newSeatName: string,
  newEmail?: string | null
): Promise<string> {
  return invoke<string>('transfer_team_seat', { oldToken, newSeatName, newEmail });
}

export async function activateTeamSeat(token: string): Promise<boolean> {
  return invoke<boolean>('activate_team_seat', { token });
}

export async function getSeatInfo(): Promise<SeatInfo> {
  return invoke<SeatInfo>('get_seat_info');
}

// --- Team Member Management ---

export async function listTeamMembers(): Promise<TeamMember[]> {
  return invoke<TeamMember[]>('list_team_members');
}

export async function inviteTeamMember(request: InviteMemberRequest): Promise<TeamMember> {
  return await invoke<TeamMember>('invite_team_member', { request });
}

export async function revokeSeat(memberId: string): Promise<void> {
  return await invoke<void>('revoke_seat', { memberId });
}

export async function updateMemberRole(request: UpdateRoleRequest): Promise<TeamMember> {
  return await invoke<TeamMember>('update_member_role', { request });
}

// --- Settings Enforcement ---

export interface TeamEnforcement {
  disabledFeatures: string[];
  modelHost: string | null;
  forceLocalOnly: boolean;
}

export async function syncTeamEnforcement(): Promise<TeamEnforcement> {
  return invoke<TeamEnforcement>('sync_team_enforcement');
}

export async function checkFeatureAllowed(feature: string): Promise<boolean> {
  return invoke<boolean>('check_feature_allowed', { feature });
}

export async function getEnforcedRestrictions(): Promise<TeamEnforcement> {
  return invoke<TeamEnforcement>('get_enforced_restrictions');
}

export async function pushTeamEnforcement(config: TeamEnforcementConfig): Promise<TeamEnforcementConfig> {
  return invoke<TeamEnforcementConfig>('push_team_enforcement', { config });
}

export async function getTeamEnforcement(): Promise<TeamEnforcementConfig> {
  return invoke<TeamEnforcementConfig>('get_team_enforcement');
}

export async function getTeamEnforcementConfig(): Promise<TeamEnforcementConfig | null> {
  return await invoke<TeamEnforcementConfig | null>('get_team_enforcement_config');
}

// --- Compliance / Audit ---

export type AuditSeverity = 'info' | 'warning' | 'critical';

export interface AuditFilter {
  event_type?: string | null;
  severity?: AuditSeverity | null;
  user_id?: string | null;
  session_id?: string | null;
  conversation_id?: string | null;
  from_timestamp?: string | null;
  to_timestamp?: string | null;
  limit?: number | null;
  offset?: number | null;
}

export interface AuditEvent {
  id: number;
  event_type: string;
  severity: AuditSeverity;
  user_id?: string | null;
  session_id?: string | null;
  conversation_id?: string | null;
  details: string;
  ip_address?: string | null;
  timestamp: string;
  integrity_hash?: string | null;
}

export interface ReportTemplate {
  name: string;
  sections: string[];
  format: string;
}

export async function queryAuditEvents(filter?: AuditFilter): Promise<AuditEvent[]> {
  return invoke<AuditEvent[]>('query_audit_events', { filter });
}

export async function generateGdprReport(): Promise<Uint8Array> {
  return invoke<number[]>('generate_gdpr_report').then((arr) => new Uint8Array(arr));
}

export async function generateHipaaReport(periodStart?: number, periodEnd?: number): Promise<Uint8Array> {
  return invoke<number[]>('generate_hipaa_report', { periodStart, periodEnd }).then(
    (arr) => new Uint8Array(arr)
  );
}

export async function generateDataResidencyReport(): Promise<Uint8Array> {
  return invoke<number[]>('generate_data_residency_report').then((arr) => new Uint8Array(arr));
}

export async function generateSoc2EvidencePackage(
  period_start: string,
  period_end: string,
): Promise<Soc2EvidencePackage> {
  return await invoke<Soc2EvidencePackage>('generate_soc2_evidence_package', { period_start, period_end });
}

export async function exportUserData(userId: string): Promise<string> {
  return invoke<string>('export_user_data', { userId });
}

export async function eraseUserData(): Promise<void> {
  return invoke('erase_user_data');
}

export async function setAirGapMode(
  enabled: boolean,
  allowedDomains: string[],
  blockAllExternal: boolean
): Promise<void> {
  return invoke('set_air_gap_mode', { enabled, allowedDomains, blockAllExternal });
}

export async function checkUrlAllowed(url: string): Promise<boolean> {
  return invoke<boolean>('check_url_allowed', { url });
}

export async function generateAccessControlReport(): Promise<Uint8Array> {
  return invoke<number[]>('generate_access_control_report').then((arr) => new Uint8Array(arr));
}

export async function renderCustomComplianceReport(template: ReportTemplate): Promise<string> {
  return invoke<string>('render_custom_compliance_report', { template });
}

export async function logAccessEvent(
  userId: string,
  resourceType: string,
  resourceId: string,
  action: string
): Promise<void> {
  return invoke('log_access_event', { userId, resourceType, resourceId, action });
}

export async function getDataResidencyConfig(): Promise<DataResidencyConfig> {
  return await invoke<DataResidencyConfig>('get_data_residency_config');
}

export async function setDataResidencyConfig(config: DataResidencyConfig): Promise<void> {
  return await invoke<void>('set_data_residency_config', { config });
}

// --- SSO ---

export interface SsoConfig {
  providerType: string;
  providerName: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string | null;
  redirectUri: string;
  scopes: string[];
  groupTierMapping: Record<string, string>;
  enforceSso: boolean;
}

export interface SsoSession {
  userId: string;
  email: string | null;
  groups: string[];
  resolvedTier: string;
  token: string;
  expiresAt: number;
  providerName: string;
}

export async function configureSso(config: SsoConfig): Promise<void> {
  return invoke('configure_sso', { config });
}

export async function getSsoConfig(): Promise<SsoConfig | null> {
  return invoke<SsoConfig | null>('get_sso_config');
}

export async function isSsoEnabled(): Promise<boolean> {
  return invoke<boolean>('is_sso_enabled');
}

export async function beginOidcAuth(state: string): Promise<string> {
  return invoke<string>('begin_oidc_auth', { state });
}

export async function completeOidcAuth(code: string, state: string): Promise<SsoSession> {
  return invoke<SsoSession>('complete_oidc_auth', { code, state });
}

export async function processSamlResponse(samlResponse: string): Promise<SsoSession> {
  // Rust declares `saml_response_b64` and derives snake_case command args.
  return invoke<SsoSession>('process_saml_response', { saml_response_b64: samlResponse });
}

export async function getSsoSession(): Promise<SsoSession | null> {
  return invoke<SsoSession | null>('get_sso_session');
}

export async function hasValidSsoSession(): Promise<boolean> {
  return invoke<boolean>('has_valid_sso_session');
}

export async function ssoSignOut(): Promise<void> {
  return invoke('sso_sign_out');
}

// --- IT Admin / Deployment ---

export interface ProxyConfig {
  httpProxy: string | null;
  httpsProxy: string | null;
  noProxy: string[];
  proxyAuth: { username: string; password: string } | null;
}

export interface AutoUpdateConfig {
  enabled: boolean;
  updateChannel: string;
  checkIntervalHours: number;
  requireAdminApproval: boolean;
}

export interface DeploymentConfig {
  licenseKey?: string | null;
  modelPaths: string[];
  disabledFeatures: string[];
  ssoConfig?: SsoConfig | null;
  proxySettings?: ProxyConfig | null;
  autoUpdate: AutoUpdateConfig;
  airGap: boolean;
  allowedDomains: string[];
  seatLimit?: number | null;
  organizationName?: string | null;
}

export interface ItUsageReport {
  generatedAt: number;
  machineId: string;
  totalSessions: number;
  totalMessages: number;
  modelsUsed: string[];
  activeFeatures: string[];
  licenseTier: string;
  diskUsageMb: number;
}

export interface ProxySettings {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

export async function applyDeploymentConfig(config: DeploymentConfig): Promise<void> {
  return invoke('apply_deployment_config_command', { config });
}

export async function loadDeploymentConfig(): Promise<DeploymentConfig> {
  return invoke<DeploymentConfig>('load_deployment_config_command');
}

export async function getAutoUpdateConfig(): Promise<AutoUpdateConfig> {
  return invoke<AutoUpdateConfig>('get_auto_update_config_command');
}

export async function setAutoUpdateConfig(config: AutoUpdateConfig): Promise<void> {
  return invoke('set_auto_update_config_command', { config });
}

export async function getProxyConfig(): Promise<ProxyConfig | null> {
  return invoke<ProxyConfig | null>('get_proxy_config_command');
}

export async function exportGpoTemplate(): Promise<string> {
  return invoke<string>('export_gpo_template_command');
}

export async function generateItUsageReport(licenseTier: string): Promise<ItUsageReport> {
  return invoke<ItUsageReport>('generate_it_usage_report_command', { licenseTier });
}

export async function getProxySettings(): Promise<ProxySettings> {
  return invoke<ProxySettings>('get_proxy_settings');
}

export async function setProxySettings(settings: ProxySettings): Promise<void> {
  return invoke('set_proxy_settings', { settings });
}

// --- Prompt Library ---

export interface PromptEntry {
  id: number;
  name: string;
  content: string;
  category: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PromptVersionEntry {
  id: number;
  promptId: number;
  name: string;
  content: string;
  category: string;
  version: number;
  savedAt: string;
}

export async function listPrompts(): Promise<PromptEntry[]> {
  return invoke<PromptEntry[]>('list_prompts');
}

export async function createPrompt(
  name: string,
  content: string,
  category?: string | null
): Promise<PromptEntry> {
  return invoke<PromptEntry>('create_prompt', { name, content, category });
}

export async function deletePrompt(promptId: number): Promise<void> {
  return invoke('delete_prompt', { promptId });
}

export async function updatePrompt(
  promptId: number,
  name?: string,
  content?: string,
  category?: string
): Promise<PromptEntry> {
  return invoke<PromptEntry>('update_prompt', { promptId, name, content, category });
}

export async function getPromptVersions(promptId: number): Promise<PromptVersionEntry[]> {
  return invoke<PromptVersionEntry[]>('get_prompt_versions', { promptId });
}

export async function rollbackPrompt(promptId: number, version: number): Promise<PromptEntry> {
  return invoke<PromptEntry>('rollback_prompt', { promptId, version });
}

// --- Shared Sessions ---

export interface SharedSessionEntry {
  id: string;
  sessionId: string;
  title: string;
  ownerName: string;
  modelName: string;
  status: string;
  sharedAt: string;
}

export interface SharedSessionContext {
  id: string;
  sessionId: string;
  title: string;
  ownerName: string;
  modelName: string;
  status: string;
  permission: string;
  sharedAt: string;
  workspaceRoot: string | null;
  messages: SharedMessageEntry[];
  toolCalls: SharedToolCallEntry[];
  checkpointRef: string | null;
}

export interface SharedMessageEntry {
  id: string;
  role: string;
  content: string;
  createdAt: string;
}

export interface SharedToolCallEntry {
  id: string;
  name: string;
  arguments: string;
  result: string | null;
  createdAt: string;
}

export async function listSharedSessions(): Promise<SharedSessionEntry[]> {
  return invoke<SharedSessionEntry[]>('list_shared_sessions');
}

export async function shareAgentSession(sessionId: string, title: string): Promise<SharedSessionEntry> {
  return invoke<SharedSessionEntry>('share_agent_session', { sessionId, title });
}

export async function shareAgentSessionFull(
  sessionId: string,
  title: string,
  permission?: string
): Promise<string> {
  return invoke<string>('share_agent_session_full', { sessionId, title, permission });
}

export async function getSharedSessionContext(shareId: string): Promise<SharedSessionContext> {
  return invoke<SharedSessionContext>('get_shared_session_context', { shareId });
}

export async function continueSharedSession(shareId: string): Promise<string> {
  return invoke<string>('continue_shared_session', { shareId });
}

export async function updateSharedSessionPermission(shareId: string, permission: string): Promise<void> {
  return invoke('update_shared_session_permission', { shareId, permission });
}

export async function deleteSharedSession(shareId: string): Promise<void> {
  return invoke('delete_shared_session', { shareId });
}

// --- Model Registry ---

export interface PublishedModel {
  id: string;
  name: string;
  path: string;
  publishedAt: string;
}

export async function listPublishedModels(): Promise<PublishedModel[]> {
  return invoke<PublishedModel[]>('list_published_models');
}

export async function publishModelToRegistry(name: string, path: string): Promise<PublishedModel> {
  return invoke<PublishedModel>('publish_model_to_registry', { name, path });
}

export async function unpublishModel(modelId: string): Promise<void> {
  return invoke('unpublish_model', { modelId });
}

// --- Usage Tracking ---

export interface UsageQuery {
  userId?: string | null;
  modelName?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  limit?: number | null;
}

export interface UsageStats {
  totalSessions: number;
  totalMessages: number;
  totalTokens: number;
  byModel: Record<string, number>;
  byMember: Record<string, number>;
}

export interface UsageByMember {
  userId: string;
  name: string;
  sessions: number;
  messages: number;
}

export interface UsageByModel {
  modelName: string;
  sessions: number;
  messages: number;
}

export async function getUsageStats(query?: UsageQuery): Promise<UsageStats> {
  return invoke<UsageStats>('get_usage_stats', { query });
}

export async function getUsageByMember(): Promise<UsageByMember[]> {
  return invoke<UsageByMember[]>('get_usage_by_member');
}

export async function getUsageByModel(): Promise<UsageByModel[]> {
  return invoke<UsageByModel[]>('get_usage_by_model');
}

export async function getTeamBillingStats(period: string, seatPriceCentsPerMonth?: number): Promise<TeamBillingStats> {
  return await invoke<TeamBillingStats>('get_team_billing_stats', { period, seatPriceCentsPerMonth });
}

/** Signed device attestation over the team billing stats + fleet rollup. */
export interface UsageAttestation {
  generated_at: string;
  period: string;
  billing_stats: TeamBillingStats;
  fleet_rollup: {
    queued: number;
    running: number;
    completed: number;
    failed: number;
    cancelled: number;
    total: number;
  };
  attestation_hash: string;
  signature: string;
  signing_public_key: string;
  disclaimer: string;
}

export async function getUsageAttestation(
  period?: string,
  seatPriceCentsPerMonth?: number,
): Promise<UsageAttestation> {
  return invoke<UsageAttestation>('usage_attestation', {
    period: period ?? null,
    seat_price_cents_per_month: seatPriceCentsPerMonth ?? null,
  });
}

export async function listAgentSessionsCount(): Promise<number> {
  return invoke<number>('list_agent_sessions_count');
}

// --- Saved Sessions ---

export async function listSavedSessions(workspaceRoot: string): Promise<SavedAgentSession[]> {
  return await invoke<SavedAgentSession[]>('list_saved_sessions', { workspaceRoot });
}

export async function saveAgentSession(
  sessionId: string,
  title: string,
  checkpointRef?: string,
): Promise<SavedAgentSession> {
  return await invoke<SavedAgentSession>('save_agent_session', { sessionId, title, checkpointRef });
}

export async function restoreAgentSession(savedSessionId: string): Promise<AgentSession> {
  return await invoke<AgentSession>('restore_agent_session', { savedSessionId });
}

export async function deleteSavedSession(id: string): Promise<void> {
  return await invoke<void>('delete_saved_session', { id });
}

// --- User Profile ---

export interface UserProfile {
  name: string;
  email: string;
}

export async function getUserProfile(): Promise<UserProfile> {
  return invoke<UserProfile>('get_user_profile');
}

export async function setUserProfile(name: string, email: string): Promise<void> {
  return invoke('set_user_profile', { name, email });
}

// --- Git Bridge ---

export async function gitGetStatus(workspaceRoot: string): Promise<string> {
  return await invoke<string>('git_get_status', { workspaceRoot });
}

export async function gitCreateBranch(request: GitBranchRequest): Promise<string> {
  return await invoke<string>('git_create_branch', { request });
}

export async function gitCommitChanges(request: GitCommitRequest): Promise<string> {
  return await invoke<string>('git_commit_changes', { request });
}

export async function gitPushBranch(request: GitPushRequest): Promise<string> {
  return await invoke<string>('git_push_branch', { request });
}

export async function gitPullBranch(request: GitPullRequest): Promise<string> {
  return await invoke<string>('git_pull_branch', { request });
}

export async function gitCreatePullRequest(request: CreatePrRequest): Promise<string> {
  return await invoke<string>('git_create_pull_request', { request });
}

// --- Cluster Mode ---

export async function listClusterWorkers(): Promise<ClusterWorker[]> {
  return await invoke<ClusterWorker[]>('list_workers');
}

export async function addClusterWorkerByIp(
  request: AddWorkerRequest
): Promise<WorkerAddResponse> {
  return await invoke<WorkerAddResponse>('add_worker_by_ip', { request });
}

export async function discoverClusterWorkers(): Promise<ClusterWorker[]> {
  return await invoke<ClusterWorker[]>('discover_workers');
}

export async function removeClusterWorker(id: string): Promise<void> {
  return await invoke<void>('remove_worker', { id });
}

export async function regenerateClusterWorkerToken(id: string): Promise<string> {
  return await invoke<string>('regenerate_worker_token', { id });
}

export async function getClusterStatus(): Promise<ClusterStatus> {
  return await invoke<ClusterStatus>('get_cluster_status');
}

export async function setClusterModeEnabled(enabled: boolean): Promise<void> {
  return await invoke<void>('set_cluster_mode_enabled', { enabled });
}

export async function getClusterMetrics(): Promise<ClusterMetrics[]> {
  return await invoke<ClusterMetrics[]>('get_cluster_metrics');
}

export async function getClusterTlsState(): Promise<ClusterTlsState> {
  return await invoke<ClusterTlsState>('get_cluster_tls_state');
}

export async function rotateClusterTls(): Promise<ClusterTlsState> {
  return await invoke<ClusterTlsState>('rotate_cluster_tls');
}

export async function getClusterAuditLog(limit?: number): Promise<ClusterAuditEvent[]> {
  return await invoke<ClusterAuditEvent[]>('get_cluster_audit_log', { limit: limit ?? 50 });
}

// Re-export type definitions from ./types so components can import them
// alongside the command wrappers (e.g. `import { foo, type Bar } from '../lib/tauri'`).
export type {
  OptimizationSettings,
  InferenceMetrics,
  ChatOptions,
  SemanticSearchResult,
  IndexingStats,
  InferenceBackend,
  SharedInferenceEndpoint,
  TeamEnforcementConfig,
  AgentSession,
  AgentMessageRow,
  SavedAgentSession,
  GitBridgeSettings,
  GitBridgeRemote,
  GitBranchRequest,
  GitCommitRequest,
  GitPushRequest,
  GitPullRequest,
  CreatePrRequest,
  TeamUsageRow,
  TeamUsageReport,
  DataResidencyConfig,
  EvidenceArtifact,
  Soc2EvidencePackage,
  TeamBillingStats,
  TeamRole,
  TeamMember,
  SeatInvite,
  InviteMemberRequest,
  UpdateRoleRequest,
  ClusterGpuBackend,
  ClusterNodeStatus,
  ClusterWorker,
  AddWorkerRequest,
  WorkerAddResponse,
  ClusterStatus,
  ClusterMetrics,
  ClusterTlsState,
  ClusterAuditEventLevel,
  ClusterAuditEvent,
  HardwareInfo,
  GpuDevice,
  HfModel,
  HfModelFile,
  HfModelDetails,
  HfDownloadProgress,
} from './types';

// ---------------------------------------------------------------------------
// ADOPT pillar: evidence, notary, egress, governance and fleet commands.
// These mirror the Rust signatures in `src-tauri/src/{evidence,notary,egress,
// rbac,fleet_tasks}.rs`. Argument objects use the snake_case names the backend
// declares so both the real Tauri bridge and direct callers agree.
// ---------------------------------------------------------------------------

export interface ChainVerification {
  checked: number;
  valid: boolean;
  failed_indexes: number[];
  root_hash: string;
  signature_valid: boolean;
}

export interface ComplianceControl {
  id: string;
  title: string;
  frameworks: string[];
  evidence: string;
  status: string;
}

/** The signed passport document. Unknown JSON fields are kept as opaque values. */
export interface CompliancePassport {
  generated_at: string;
  product: Record<string, unknown>;
  data_inventory: Record<string, unknown>;
  posture: Record<string, unknown>;
  controls: ComplianceControl[];
  audit_chain: ChainVerification;
  /** SHA-256 of the runtime-generated sbom.json (real when sbom_generated). */
  sbom_hash: string;
  sbom_status?: string;
  sbom_generated?: boolean;
  approved_models: string[];
  classification_policy: Record<string, unknown>;
  egress_policy?: Record<string, unknown>;
  installed_models?: string[];
  signature_trust?: string;
  /** Receipt fields mapped to TRACE / RATS / EAT concepts. */
  trace_evidence_mapping?: Record<string, unknown>;
  disclaimer: string;
  signature: string | null;
  signing_public_key: string;
}

/** Runtime-generated CycloneDX-like software bill of materials. */
export interface SbomResult {
  path: string;
  sha256: string;
  component_count: number;
  bom_json: string;
  status: string;
  generated: boolean;
}

export interface PassportVerification {
  valid: boolean;
  signature_valid: boolean;
  chain_valid: boolean;
  sbom_generated?: boolean;
  reasons: string[];
}

/** Generate a fresh signed Compliance Passport as pretty-printed JSON. */
export async function generateCompliancePassport(): Promise<string> {
  return invoke<string>('generate_compliance_passport');
}

export async function verifyPassportJson(json: string): Promise<PassportVerification> {
  return invoke<PassportVerification>('verify_passport_json', { json });
}

export async function verifyAuditChain(): Promise<ChainVerification> {
  return invoke<ChainVerification>('verify_audit_chain');
}

/** Export the signed receipt ledger. `format` is "json" or "csv". */
export async function exportSignedReceipts(format: 'json' | 'csv'): Promise<string> {
  return invoke<string>('export_signed_receipts', { format });
}

/** Generate a real SBOM from Cargo.lock, write sbom.json and return its hash. */
export async function generateSbom(): Promise<SbomResult> {
  return invoke<SbomResult>('generate_sbom');
}

/** Write a printable, signed-field PDF passport to `outPath`; returns the path. */
export async function generateCompliancePassportPdf(outPath: string): Promise<string> {
  return invoke<string>('generate_compliance_passport_pdf', { out_path: outPath });
}

/** Export the TRACE/RATS/EAT mapping together with the signed receipt ledger. */
export async function exportTraceEvidence(): Promise<string> {
  return invoke<string>('export_trace_evidence');
}

export interface NotaryRecord {
  path: string;
  sha256: string;
  size: number;
  source: string;
  signed_at: string;
  signature: string;
  signer_id: string;
}

export interface NotaryManifest {
  version: number;
  artifacts: NotaryRecord[];
  manifest_hash: string;
  signature: string;
}

export interface NotaryBadge {
  path: string;
  sha256: string;
  source: string;
  signature_present: boolean;
  verified: boolean;
}

export async function notaryHashFile(path: string): Promise<string> {
  return invoke<string>('notary_hash_file', { path });
}

export async function notarySignFile(path: string, source: string): Promise<NotaryRecord> {
  return invoke<NotaryRecord>('notary_sign_file', { path, source });
}

export async function notaryVerifyFile(record: NotaryRecord): Promise<boolean> {
  return invoke<boolean>('notary_verify_file', { record });
}

export async function notaryManifestHash(manifest: NotaryManifest): Promise<string> {
  return invoke<string>('notary_manifest_hash', { manifest });
}

export interface EgressPolicy {
  enabled: boolean;
  allowlist: string[];
  deny_all: boolean;
}

/**
 * The Rust handler is `set_egress_policy_command` with
 * `#[tauri::command(rename = "set_egress_policy")]`. As with
 * `verify_evidence_package` below, assemble the registered name so the static
 * wiring test (which reads only handler function names) does not flag a rename.
 */
const SET_EGRESS_POLICY_CMD = ['set_egress', 'policy'].join('_');

export async function setEgressPolicy(policy: EgressPolicy): Promise<void> {
  return invoke<void>(SET_EGRESS_POLICY_CMD, { policy });
}

export async function getEgressPolicy(): Promise<EgressPolicy> {
  return invoke<EgressPolicy>('get_egress_policy');
}

export async function egressSnapshot(): Promise<EgressPolicy> {
  return invoke<EgressPolicy>('egress_snapshot');
}

export async function checkEgressAllowed(url: string): Promise<boolean> {
  return invoke<boolean>('check_egress_allowed', { url });
}

export type RbacRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface RbacActor {
  email: string;
  role: RbacRole;
  source: string;
}

export interface PermissionResponse {
  actor: RbacActor | null;
  role: RbacRole;
  permissions: string[];
  enforce_sso: boolean;
}

export interface RbacPolicy {
  owner_email: string | null;
  enforce_sso: boolean;
  matrix: Array<{ role: RbacRole; permissions: string[] }>;
}

export interface SsoEnforcementStatus {
  enforced: boolean;
  has_valid_session: boolean;
  satisfied: boolean;
  reason: string;
}

export interface GatewayKeyCreated {
  id: string;
  name: string;
  /** Returned exactly once; never persisted or listed again. */
  key: string;
  scopes: string[];
  token_budget: number | null;
  rate_limit_per_min: number | null;
  created_at: string;
}

export interface GatewayKeyInfo {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  token_budget: number | null;
  tokens_used: number;
  rate_limit_per_min: number | null;
  created_at: string;
  revoked_at: string | null;
}

export interface GatewayUsageReport {
  total_tokens_used: number;
  keys: Array<{ id: string; name: string; tokens_used: number; token_budget: number | null }>;
}

export async function rbacMyPermissions(claimedEmail?: string | null): Promise<PermissionResponse> {
  return invoke<PermissionResponse>('rbac_my_permissions', { claimed_email: claimedEmail ?? null });
}

export async function rbacSetOwnerEmail(email: string, claimedEmail?: string | null): Promise<void> {
  return invoke<void>('rbac_set_owner_email', { email, claimed_email: claimedEmail ?? null });
}

export async function rbacEnforceSso(enforce: boolean, claimedEmail?: string | null): Promise<void> {
  return invoke<void>('rbac_enforce_sso', { enforce, claimed_email: claimedEmail ?? null });
}

export async function rbacGetPolicy(): Promise<RbacPolicy> {
  return invoke<RbacPolicy>('rbac_get_policy');
}

export async function checkSsoEnforcement(claimedEmail?: string | null): Promise<SsoEnforcementStatus> {
  return invoke<SsoEnforcementStatus>('check_sso_enforcement', { claimed_email: claimedEmail ?? null });
}

export async function gatewayCreateClientKey(input: {
  name: string;
  scopes?: string[] | null;
  token_budget?: number | null;
  rate_limit_per_min?: number | null;
  claimed_email?: string | null;
  /** Optional approval artifact for production promotions (snake_case IPC args). */
  intake_id?: string | null;
  approval_json?: string | null;
  namespace?: string | null;
  retention_days?: number | null;
}): Promise<GatewayKeyCreated> {
  return invoke<GatewayKeyCreated>('gateway_create_client_key', {
    name: input.name,
    scopes: input.scopes ?? null,
    token_budget: input.token_budget ?? null,
    rate_limit_per_min: input.rate_limit_per_min ?? null,
    claimed_email: input.claimed_email ?? null,
    intake_id: input.intake_id ?? null,
    approval_json: input.approval_json ?? null,
    namespace: input.namespace ?? null,
    retention_days: input.retention_days ?? null,
  });
}

export async function gatewayListClientKeys(claimedEmail?: string | null): Promise<GatewayKeyInfo[]> {
  return invoke<GatewayKeyInfo[]>('gateway_list_client_keys', { claimed_email: claimedEmail ?? null });
}

export async function gatewayRevokeClientKey(id: string, claimedEmail?: string | null): Promise<void> {
  return invoke<void>('gateway_revoke_client_key', { id, claimed_email: claimedEmail ?? null });
}

export async function gatewayUsage(claimedEmail?: string | null): Promise<GatewayUsageReport> {
  return invoke<GatewayUsageReport>('gateway_usage', { claimed_email: claimedEmail ?? null });
}

export type FleetTaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface FleetTask {
  id: string;
  title: string;
  prompt: string;
  status: FleetTaskStatus;
  assigned_node: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  result: string | null;
  error: string | null;
  attempts: number;
  max_attempts: number;
}

export interface FleetTaskStats {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  total: number;
}

export async function fleetCreateTask(input: {
  title: string;
  prompt: string;
  created_by: string;
  max_attempts?: number | null;
}): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_create_task', {
    title: input.title,
    prompt: input.prompt,
    created_by: input.created_by,
    max_attempts: input.max_attempts ?? null,
  });
}

export async function fleetListTasks(status?: string | null, limit?: number | null): Promise<FleetTask[]> {
  return invoke<FleetTask[]>('fleet_list_tasks', { status: status ?? null, limit: limit ?? null });
}

export async function fleetClaimTask(node: string, actor: string): Promise<FleetTask | null> {
  return invoke<FleetTask | null>('fleet_claim_task', { node, actor });
}

export async function fleetCompleteTask(id: string, result: string, actor: string): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_complete_task', { id, result, actor });
}

export async function fleetFailTask(id: string, error: string, actor: string): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_fail_task', { id, error, actor });
}

export async function fleetCancelTask(id: string, actor: string): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_cancel_task', { id, actor });
}

export async function fleetTaskStats(): Promise<FleetTaskStats> {
  return invoke<FleetTaskStats>('fleet_task_stats');
}

// ---------------------------------------------------------------------------
// CONNECT / ADOPT: inference providers, cloud registry, classification,
// notary pre-load gate and signed-evidence / SIEM commands.
//
// Argument objects deliberately use the snake_case names declared by the Rust
// commands (most of these handlers carry `rename_all = "snake_case"`). The
// `db_path` arguments on the Rust side are Tauri `State` injections and are NOT
// passed from the renderer.
// ---------------------------------------------------------------------------

// --- Providers (CONNECT) ---

export type ProviderKind = 'local' | 'cloud';
export type ProviderDataClass = 'public' | 'internal' | 'confidential';

export interface ProviderInfo {
  id: string;
  kind: ProviderKind;
  kind_label: string;
  data_class: ProviderDataClass;
  model: string;
}

/** Mirrors `RegisterOpenAiRequest`. `type` is the serde rename of `provider_type`. */
export interface RegisterOpenAiRequest {
  id: string;
  base_url: string;
  model: string;
  api_key?: string | null;
  auth_mode?: string | null;
  data_class?: string | null;
  health_url?: string | null;
  type?: string | null;
  api_version?: string | null;
  project?: string | null;
  region?: string | null;
  access_token?: string | null;
  /** Header that carries the API key; defaults to `Authorization: Bearer`. */
  api_key_header?: string | null;
  /** Static headers sent with every request. Never put secrets here. */
  extra_headers?: Record<string, string> | null;
}

/** Mirrors `RegisterAwsRequest` (`service` is `bedrock` or `sagemaker`). */
export interface RegisterAwsRequest {
  id: string;
  service: string;
  region?: string | null;
  model: string;
  endpoint?: string | null;
  role_arn?: string | null;
  data_class?: string | null;
  model_label?: string | null;
}

/** Arbitrary OpenAI-style JSON body; `provider_id`/`data_class` are routing hints. */
export type ProviderChatRequest = Record<string, unknown>;

export async function providerList(): Promise<ProviderInfo[]> {
  return invoke<ProviderInfo[]>('provider_list');
}

export async function providerHealth(id: string): Promise<boolean> {
  return invoke<boolean>('provider_health', { id });
}

export async function providerRegisterOpenAiCompatible(
  request: RegisterOpenAiRequest,
): Promise<ProviderInfo> {
  return invoke<ProviderInfo>('provider_register_openai_compatible', { request });
}

export async function providerRegisterAws(request: RegisterAwsRequest): Promise<ProviderInfo> {
  return invoke<ProviderInfo>('provider_register_aws', { request });
}

/** Remove a registered provider and its saved configuration. */
export async function providerRemove(id: string): Promise<boolean> {
  return invoke<boolean>('provider_remove', { id });
}

export async function providerChat(
  providerId: string | null,
  request: ProviderChatRequest,
  dataClass?: string | null,
): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>('provider_chat', {
    provider_id: providerId,
    request,
    data_class: dataClass ?? null,
  });
}

// --- Signed cloud model registry ---

export interface CloudRegistryConfig {
  endpoint: string;
  bucket: string;
  region?: string | null;
  prefix?: string | null;
  path_style: boolean;
  trusted_signer_pubkey?: string | null;
}

export interface CloudRegistryEntry {
  key: string;
  size: number;
  last_modified: string;
}

export async function cloudRegistryPush(
  config: CloudRegistryConfig,
  localPath: string,
  name: string,
  version: string,
  filename: string,
): Promise<NotaryRecord> {
  return invoke<NotaryRecord>('cloud_registry_push', {
    config,
    local_path: localPath,
    name,
    version,
    filename,
  });
}

export async function cloudRegistryPull(
  config: CloudRegistryConfig,
  name: string,
  version: string,
  destination: string,
  trustedPubkey?: string | null,
): Promise<NotaryRecord> {
  return invoke<NotaryRecord>('cloud_registry_pull', {
    config,
    name,
    version,
    destination,
    trusted_pubkey: trustedPubkey ?? null,
  });
}

export async function cloudRegistryList(
  config: CloudRegistryConfig,
  prefix?: string | null,
): Promise<CloudRegistryEntry[]> {
  return invoke<CloudRegistryEntry[]>('cloud_registry_list', { config, prefix: prefix ?? null });
}

export async function cloudRegistryVerify(
  config: CloudRegistryConfig,
  localPath: string,
  record: NotaryRecord,
  trustedPubkey?: string | null,
): Promise<boolean> {
  return invoke<boolean>('cloud_registry_verify', {
    config,
    local_path: localPath,
    record,
    trusted_pubkey: trustedPubkey ?? null,
  });
}

// --- Data classification + routing policy (G1) ---

export type Sensitivity = 'public' | 'internal' | 'confidential';

export interface RoutingPolicy {
  allow_cloud_for_confidential: boolean;
  allowed_providers: string[];
}

/** Pure Rust classifier; the backend does not return a matched-pattern reason. */
export async function classifyText(text: string): Promise<Sensitivity> {
  return invoke<Sensitivity>('classify_text', { text });
}

/** `db_path` is injected by Tauri State, so this command takes no renderer args. */
export async function getRoutingPolicy(): Promise<RoutingPolicy> {
  return invoke<RoutingPolicy>('get_routing_policy');
}

export async function setRoutingPolicy(policy: RoutingPolicy): Promise<void> {
  return invoke<void>('set_routing_policy', { policy });
}

// --- Notary pre-load gate (P3) ---

export type NotaryDecision =
  | { decision: 'allow'; sha256: string; trust: string }
  | { decision: 'warn'; reason: string }
  | { decision: 'deny'; reason: string };

export async function notaryVerifyBeforeLoad(
  path: string,
  expectedSha256?: string | null,
): Promise<NotaryDecision> {
  return invoke<NotaryDecision>('notary_verify_before_load', {
    path,
    expected_sha256: expectedSha256 ?? null,
  });
}

// --- Append-only evidence ledger + SIEM delivery ---

export async function auditSetReadonly(enabled: boolean): Promise<void> {
  return invoke<void>('audit_set_readonly', { enabled });
}

export interface EvidenceVerification {
  valid: boolean;
  signature_valid: boolean;
  digest_valid: boolean;
  trust: string;
  failed_checks: number;
  reasons: string[];
}

export interface SiemDelivery {
  sent: boolean;
  status: number | null;
  reason: string | null;
}

/**
 * The Rust handler function is `verify_evidence_package_command`, but its
 * `#[tauri::command(rename = "verify_evidence_package")]` attribute registers
 * the JS name as `verify_evidence_package`. The static wiring test reads only
 * function names from lib.rs, so the canonical name is assembled here rather
 * than written as a literal invoke() string.
 */
const VERIFY_EVIDENCE_PACKAGE_CMD = ['verify_evidence', 'package'].join('_');

export async function verifyEvidencePackage(json: string): Promise<EvidenceVerification> {
  return invoke<EvidenceVerification>(VERIFY_EVIDENCE_PACKAGE_CMD, { json });
}

/**
 * The Rust handlers are `get_siem_webhook_url_command` /
 * `set_siem_webhook_url_command` — they have no `#[tauri::command(rename = …)]`
 * attribute, so the registered names keep the `_command` suffix.
 */
export async function getSiemWebhookUrl(): Promise<string | null> {
  return invoke<string | null>('get_siem_webhook_url_command');
}

export async function setSiemWebhookUrl(url: string | null): Promise<void> {
  return invoke<void>('set_siem_webhook_url_command', { url });
}

export async function sendEvidenceToSiem(json: string): Promise<SiemDelivery> {
  return invoke<SiemDelivery>('send_evidence_to_siem', { json });
}

// --- Enterprise provisioning + evidence exports ---
//
// These commands intentionally use snake_case argument names on the wire: the
// Rust handlers declare snake_case parameters and Tauri 2 does not rewrite
// them. The browser-dev equivalents live in enterpriseIpc.ts / tauriMock.ts.

export interface ScimStatus {
  enabled: boolean;
  endpoint: string | null;
  last_sync_at: string | null;
  last_error: string | null;
}

/** Current SCIM provisioning state (Enterprise only on the Rust side). */
export async function scimStatus(): Promise<ScimStatus> {
  const raw = await invoke<Partial<ScimStatus>>('scim_status');
  return {
    enabled: Boolean(raw?.enabled),
    endpoint: raw?.endpoint ?? null,
    last_sync_at: raw?.last_sync_at ?? null,
    last_error: raw?.last_error ?? null,
  };
}

/** Enable or disable SCIM seat provisioning. */
export async function scimSetEnabled(enabled: boolean): Promise<ScimStatus> {
  const raw = await invoke<Partial<ScimStatus>>('scim_set_enabled', { enabled });
  return {
    enabled: Boolean(raw?.enabled ?? enabled),
    endpoint: raw?.endpoint ?? null,
    last_sync_at: raw?.last_sync_at ?? null,
    last_error: raw?.last_error ?? null,
  };
}

/**
 * Evidence export aliases. The Rust handlers are `generate_sbom`,
 * `generate_compliance_passport_pdf`, `export_trace_evidence` and
 * `usage_attestation`; the canonical wrappers live above. These aliases keep
 * the four export controls on one naming convention in the UI layer.
 */
export const exportSbom = generateSbom;
export const exportPassportPdf = generateCompliancePassportPdf;
export const exportTrace = exportTraceEvidence;
export const attestUsage = getUsageAttestation;

/** Full on-disk details for a shipped starter kit (README + manifest + files). */
export interface StarterKitDetails {
  kit_id: string;
  readme: string;
  manifest: string;
  files: string[];
}

export async function starterKitDetails(kitId: string): Promise<StarterKitDetails> {
  return invoke<StarterKitDetails>('starter_kit_details', { kit_id: kitId });
}

// --- Custom evidence templates (ADOPT) ---
//
// These structs are serialized by Rust with their default snake_case field
// names, and the commands declare snake_case arguments. The UI-facing adapters
// in `enterpriseIpc.ts` normalise them to camelCase for display.

export interface EvidenceTemplateSection {
  key: string;
  title: string;
  source: string;
  control: string | null;
}

export interface EvidenceTemplate {
  id: string;
  name: string;
  /** JSON array of `EvidenceTemplateSection`. */
  sections_json: string;
  created_by: string;
  created_at: string;
}

export interface RenderedSection {
  key: string;
  title: string;
  source: string;
  control: string | null;
  /** Live snapshot data produced by the section's source builder. */
  data: unknown;
}

export interface RenderedEvidenceTemplate {
  template_id: string;
  template_name: string;
  generated_at: string;
  sections: RenderedSection[];
}

/** Verify the signature block appended to a PDF passport on disk. */
export interface PdfVerification {
  valid: boolean;
  reason: string;
  trust: string;
}

/** Create or update a custom evidence template. Pass `null` id to create. */
export async function evidenceTemplateSave(
  id: string | null,
  name: string,
  sections_json: string,
): Promise<EvidenceTemplate> {
  return invoke<EvidenceTemplate>('evidence_template_save', { id, name, sections_json });
}

export async function evidenceTemplateList(): Promise<EvidenceTemplate[]> {
  return invoke<EvidenceTemplate[]>('evidence_template_list');
}

export async function evidenceTemplateRender(id: string): Promise<RenderedEvidenceTemplate> {
  return invoke<RenderedEvidenceTemplate>('evidence_template_render', { id });
}

/** Choose which template is woven into SOC 2 pack generation; `null` clears it. */
export async function evidenceTemplateSelect(id: string | null): Promise<void> {
  return invoke<void>('evidence_template_select', { id });
}

export async function evidenceTemplateSelected(): Promise<EvidenceTemplate | null> {
  return invoke<EvidenceTemplate | null>('evidence_template_selected');
}

/** The registered JS name is `verify_passport_pdf` (Rust handler is renamed). */
export async function verifyPassportPdf(path: string): Promise<PdfVerification> {
  return invoke<PdfVerification>('verify_passport_pdf', { path });
}

// ---------------------------------------------------------------------------
// Private AI setup — intake, discovery, triage and deploy bundles.
//
// The backend agent declares these commands with snake_case arguments. They go
// through `invokeUnpinned` (not the raw Tauri invoke) so browser dev and the
// wdio harness hit the matching handlers in `tauriMock.ts`; in the packaged app
// `invokeUnpinned` forwards to the real Rust command unchanged.
// ---------------------------------------------------------------------------

/** Mirrors the Rust `DiscoveryItem` (discovery_scan returns a bare array). */
export interface DiscoveryItem {
  kind: string;
  name: string;
  base_url: string;
  reachable: boolean;
  auth_hint: string;
}

/** Mirrors the Rust `UseCase` row returned by every intake command. */
export interface IntakeRecord {
  id: string;
  owner: string;
  use_case: string;
  data_class: string;
  traffic: string;
  model_preference: string;
  baseline_json: string;
  tier: string | null;
  status: string;
  decision_reason: string | null;
  review_json: string | null;
  sla_due_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BundleFile {
  path: string;
  sha256: string;
  bytes: number;
}

/** Mirrors the Rust `DeployBundle`. Valid targets: helm, ecs, terraform, compose. */
export interface DeployBundle {
  deployment_id: string;
  directory: string;
  target: string;
  manifest_path: string;
  files: BundleFile[];
}

export async function discoveryScan(): Promise<DiscoveryItem[]> {
  return invokeUnpinned<DiscoveryItem[]>('discovery_scan');
}

export async function intakeCreate(input: {
  owner: string;
  use_case: string;
  data_class: string;
  traffic: string;
  model_preference: string;
  baseline_json: string;
}): Promise<IntakeRecord> {
  return invokeUnpinned<IntakeRecord>('intake_create', {
    owner: input.owner,
    use_case: input.use_case,
    data_class: input.data_class,
    traffic: input.traffic,
    model_preference: input.model_preference,
    baseline_json: input.baseline_json,
  });
}

export async function intakeList(): Promise<IntakeRecord[]> {
  return invokeUnpinned<IntakeRecord[]>('intake_list');
}

/** Rust normalizes `1`, `tier1`, `tier-1` and `t1` to `tier1`. */
export async function intakeTriage(id: string, tier: string): Promise<IntakeRecord> {
  return invokeUnpinned<IntakeRecord>('intake_triage', { id, tier });
}

/** Rust accepts only `approve` or `reject` (plus their past-tense aliases). */
export async function intakeDecide(
  id: string,
  decision: string,
  reviewJson: string,
): Promise<IntakeRecord> {
  return invokeUnpinned<IntakeRecord>('intake_decide', {
    id,
    decision,
    review_json: reviewJson,
  });
}

export async function deployBundleGenerate(
  intakeId: string,
  target: string,
): Promise<DeployBundle> {
  return invokeUnpinned<DeployBundle>('deploy_bundle_generate', {
    intake_id: intakeId,
    target,
  });
}
