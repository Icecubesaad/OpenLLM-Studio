/**
 * Enterprise IPC adapters.
 *
 * Several Rust structs behind the SSO, IT-admin and enforcement commands derive
 * serde with default field names (snake_case: `provider_type`, `update_channel`,
 * `disabled_features`), while the TypeScript wrappers in `lib/tauri.ts` declare
 * camelCase. Against the real backend that means saves fail with "missing field"
 * and reads come back with undefined fields. These helpers read either style and
 * send both, so the UI works whichever way the Rust side is finally settled.
 *
 * Free-form maps (group → tier) are passed through untouched so user-defined
 * keys are never rewritten.
 */
import { invoke } from './tauriInvoke';

const MAP_FIELDS = new Set(['groupTierMapping', 'group_tier_mapping']);

const toSnake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function fromWire<T>(value: unknown): T {
  if (Array.isArray(value)) return value.map((v) => fromWire(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[toCamel(k)] = MAP_FIELDS.has(k) ? v : fromWire(v);
    }
    return out as T;
  }
  return value as T;
}

export function toWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => toWire(v));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const next = MAP_FIELDS.has(k) ? v : toWire(v);
      out[k] = next;
      out[toSnake(k)] = next;
    }
    return out;
  }
  return value;
}

export interface Enforcement {
  disabledFeatures: string[];
  modelHost: string | null;
  forceLocalOnly: boolean;
}

export interface SsoConfigView {
  providerType: string;
  providerName: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string | null;
  redirectUri: string;
  scopes: string[];
  groupTierMapping: Record<string, string>;
  enforceSso: boolean;
  /** X.509 certificate PEM used to verify signed SAML assertions. */
  samlIdpCertPem?: string | null;
}

export interface SsoSessionView {
  userId: string;
  email: string | null;
  groups: string[];
  resolvedTier: string;
  providerName: string;
  expiresAt: number;
}

export interface AutoUpdateView {
  enabled: boolean;
  updateChannel: string;
  checkIntervalHours: number;
  requireAdminApproval: boolean;
}

export interface ProxyView {
  httpProxy: string | null;
  httpsProxy: string | null;
  noProxy: string[];
}

export interface ItUsageReportView {
  generatedAt: number;
  machineId: string;
  totalSessions: number;
  totalMessages: number;
  modelsUsed: string[];
  activeFeatures: string[];
  licenseTier: string;
  diskUsageMb: number;
}

function normalizeEnforcement(raw: unknown): Enforcement {
  const r = fromWire<Partial<Enforcement>>(raw ?? {});
  return {
    disabledFeatures: Array.isArray(r.disabledFeatures) ? r.disabledFeatures : [],
    modelHost: r.modelHost ?? null,
    forceLocalOnly: Boolean(r.forceLocalOnly),
  };
}

export async function loadEnforcement(): Promise<Enforcement> {
  return normalizeEnforcement(await invoke<unknown>('get_enforced_restrictions'));
}

export async function syncEnforcement(): Promise<Enforcement> {
  return normalizeEnforcement(await invoke<unknown>('sync_team_enforcement'));
}

export async function loadSsoConfig(): Promise<SsoConfigView | null> {
  const raw = await invoke<unknown>('get_sso_config');
  if (!raw) return null;
  const r = fromWire<Partial<SsoConfigView>>(raw);
  return {
    providerType: r.providerType ?? 'oidc',
    providerName: r.providerName ?? '',
    issuerUrl: r.issuerUrl ?? '',
    clientId: r.clientId ?? '',
    clientSecret: r.clientSecret ?? null,
    redirectUri: r.redirectUri ?? '',
    scopes: Array.isArray(r.scopes) ? r.scopes : [],
    groupTierMapping: (r.groupTierMapping as Record<string, string>) ?? {},
    enforceSso: Boolean(r.enforceSso),
    samlIdpCertPem: r.samlIdpCertPem ?? null,
  };
}

export async function saveSsoConfig(config: SsoConfigView): Promise<void> {
  await invoke('configure_sso', { config: toWire(config) });
}

function normalizeSession(raw: unknown): SsoSessionView | null {
  if (!raw) return null;
  const r = fromWire<Partial<SsoSessionView>>(raw);
  return {
    userId: r.userId ?? '',
    email: r.email ?? null,
    groups: Array.isArray(r.groups) ? r.groups : [],
    resolvedTier: r.resolvedTier ?? 'free',
    providerName: r.providerName ?? '',
    expiresAt: typeof r.expiresAt === 'number' ? r.expiresAt : 0,
  };
}

export async function loadSsoSession(): Promise<SsoSessionView | null> {
  return normalizeSession(await invoke<unknown>('get_sso_session'));
}

export async function finishOidc(code: string, state: string): Promise<SsoSessionView | null> {
  return normalizeSession(await invoke<unknown>('complete_oidc_auth', { code, state }));
}

export async function startOidc(state: string): Promise<string> {
  return invoke<string>('begin_oidc_auth', { state });
}

export async function signOutSso(): Promise<void> {
  await invoke('sso_sign_out');
}

export async function loadSsoEnabled(): Promise<boolean> {
  return Boolean(await invoke<boolean>('is_sso_enabled'));
}

export async function loadAutoUpdate(): Promise<AutoUpdateView> {
  const r = fromWire<Partial<AutoUpdateView>>(await invoke<unknown>('get_auto_update_config_command'));
  return {
    enabled: Boolean(r.enabled),
    updateChannel: r.updateChannel ?? 'stable',
    checkIntervalHours: typeof r.checkIntervalHours === 'number' && r.checkIntervalHours > 0 ? r.checkIntervalHours : 24,
    requireAdminApproval: Boolean(r.requireAdminApproval),
  };
}

export async function saveAutoUpdate(config: AutoUpdateView): Promise<void> {
  await invoke('set_auto_update_config_command', { config: toWire(config) });
}

export async function loadItProxy(): Promise<ProxyView | null> {
  const raw = await invoke<unknown>('get_proxy_config_command');
  if (!raw) return null;
  const r = fromWire<Partial<ProxyView>>(raw);
  return { httpProxy: r.httpProxy ?? null, httpsProxy: r.httpsProxy ?? null, noProxy: Array.isArray(r.noProxy) ? r.noProxy : [] };
}

export interface ProxyForm {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

export async function loadProxySettings(): Promise<ProxyForm> {
  const r = fromWire<Partial<ProxyForm>>((await invoke<unknown>('get_proxy_settings')) ?? {});
  return { httpProxy: r.httpProxy ?? '', httpsProxy: r.httpsProxy ?? '', noProxy: r.noProxy ?? '' };
}

export async function saveProxySettings(settings: ProxyForm): Promise<void> {
  await invoke('set_proxy_settings', { settings: toWire(settings) });
}

export async function loadDeployment(): Promise<unknown> {
  return invoke<unknown>('load_deployment_config_command');
}

export async function applyDeployment(config: unknown): Promise<void> {
  await invoke('apply_deployment_config_command', { config: toWire(config) });
}

export async function exportGpo(): Promise<string> {
  return invoke<string>('export_gpo_template_command');
}

export async function buildItReport(licenseTier: string): Promise<ItUsageReportView> {
  return fromWire<ItUsageReportView>(await invoke<unknown>('generate_it_usage_report_command', { licenseTier }));
}

export async function buildAccessReport(): Promise<Uint8Array> {
  const raw = await invoke<number[] | string>('generate_access_control_report');
  return typeof raw === 'string' ? new TextEncoder().encode(raw) : new Uint8Array(raw);
}

export async function exportUserDataJson(userId: string): Promise<string> {
  return invoke<string>('export_user_data', { userId });
}

export async function eraseLocalUserData(): Promise<void> {
  await invoke('erase_user_data');
}

export interface AirGapView {
  enabled: boolean;
  blockExternal: boolean;
  domains: string[];
}

/** Current air-gap policy: flags live in data residency, the allow-list in the deployment config. */
export async function loadAirGap(): Promise<AirGapView> {
  const residency = fromWire<{ airGapped?: boolean; offlineMode?: boolean }>((await invoke<unknown>('get_data_residency_config')) ?? {});
  let domains: string[] = [];
  try {
    const deployment = fromWire<{ allowedDomains?: string[] }>((await invoke<unknown>('load_deployment_config_command')) ?? {});
    domains = Array.isArray(deployment.allowedDomains) ? deployment.allowedDomains : [];
  } catch {
    // No deployment config yet; the allow-list is simply empty.
  }
  return { enabled: Boolean(residency.airGapped), blockExternal: Boolean(residency.offlineMode), domains };
}

export async function saveAirGap(enabled: boolean, allowedDomains: string[], blockAllExternal: boolean): Promise<void> {
  await invoke('set_air_gap_mode', { enabled, allowedDomains, blockAllExternal });
}

export async function urlAllowed(url: string): Promise<boolean> {
  return Boolean(await invoke<boolean>('check_url_allowed', { url }));
}

export async function featureFlags(): Promise<Record<string, boolean>> {
  return invoke<Record<string, boolean>>('get_feature_flags');
}

export async function userProfile(): Promise<{ name: string; email: string }> {
  const r = (await invoke<{ name?: string; email?: string }>('get_user_profile')) ?? {};
  return { name: r.name ?? '', email: r.email ?? '' };
}

export const ENTERPRISE_FEATURE_LABELS: Record<string, string> = {
  cloud_providers: 'Cloud model providers',
  compliance_export: 'Compliance exports',
  semantic_search: 'Semantic search',
  team_dashboard: 'Team dashboard',
  shared_registry: 'Shared model registry',
  shared_sessions: 'Shared sessions',
  settings_enforcement: 'Settings enforcement',
  usage_reporting_api: 'Usage reporting',
  sso: 'Single sign-on',
  air_gap: 'Air-gap mode',
  proxy_support: 'Proxy support',
  auto_update_control: 'Auto-update control',
  custom_report_templates: 'Custom report templates',
  agent_sessions: 'Agent sessions',
  mcp_servers: 'MCP servers',
};

/** The air-gap commands take camelCase args, which Tauri maps to snake_case itself. */
export function parseDomainList(input: string): string[] {
  return input
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isLikelyEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// ---------------------------------------------------------------------------
// ADOPT pillar adapters.
//
// These commands are also wrapped in `lib/tauri.ts` (which calls the real Tauri
// bridge). The adapters here go through the shim so they work in browser dev
// mode and normalise snake_case Rust structs to camelCase views. Inputs are
// sent in both key styles by `toWire`.
// ---------------------------------------------------------------------------

/** `invoke` expects a record of arguments; `toWire` is typed as unknown. */
function wireArgs(value: unknown): Record<string, unknown> {
  return toWire(value) as Record<string, unknown>;
}

export type RbacRoleView = 'owner' | 'admin' | 'member' | 'viewer';

export interface PermissionView {
  role: RbacRoleView;
  permissions: string[];
  actor: { email: string; role: RbacRoleView; source: string } | null;
  enforceSso: boolean;
}

export interface RbacPolicyView {
  ownerEmail: string | null;
  enforceSso: boolean;
  matrix: Array<{ role: RbacRoleView; permissions: string[] }>;
}

export interface SsoEnforcementView {
  enforced: boolean;
  hasValidSession: boolean;
  satisfied: boolean;
  reason: string;
}

export interface EgressPolicyView {
  enabled: boolean;
  allowlist: string[];
  denyAll: boolean;
}

export interface GatewayKeyCreatedView {
  id: string;
  name: string;
  /** Returned exactly once; never persisted or listed again. */
  key: string;
  scopes: string[];
  tokenBudget: number | null;
  rateLimitPerMin: number | null;
  createdAt: string;
}

export interface GatewayKeyInfoView {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  tokenBudget: number | null;
  tokensUsed: number;
  rateLimitPerMin: number | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface GatewayUsageView {
  totalTokensUsed: number;
  keys: Array<{ id: string; name: string; tokensUsed: number; tokenBudget: number | null }>;
}

function normalizePermission(raw: unknown): PermissionView {
  const r = fromWire<Partial<PermissionView>>(raw ?? {});
  return {
    role: r.role ?? 'viewer',
    permissions: Array.isArray(r.permissions) ? r.permissions : [],
    actor: r.actor ?? null,
    enforceSso: Boolean(r.enforceSso),
  };
}

function normalizeEgress(raw: unknown): EgressPolicyView {
  const r = fromWire<Partial<EgressPolicyView>>(raw ?? {});
  return {
    enabled: Boolean(r.enabled),
    allowlist: Array.isArray(r.allowlist) ? r.allowlist : [],
    denyAll: Boolean(r.denyAll),
  };
}

export async function loadMyPermissions(claimedEmail?: string | null): Promise<PermissionView> {
  return normalizePermission(await invoke<unknown>('rbac_my_permissions', { claimed_email: claimedEmail ?? null }));
}

export async function setOwnerEmail(email: string, claimedEmail?: string | null): Promise<void> {
  await invoke('rbac_set_owner_email', wireArgs({ email, claimedEmail: claimedEmail ?? null }));
}

export async function setEnforceSso(enforce: boolean, claimedEmail?: string | null): Promise<void> {
  await invoke('rbac_enforce_sso', wireArgs({ enforce, claimedEmail: claimedEmail ?? null }));
}

export async function loadRbacPolicy(): Promise<RbacPolicyView> {
  const r = fromWire<Partial<RbacPolicyView>>((await invoke<unknown>('rbac_get_policy')) ?? {});
  return {
    ownerEmail: r.ownerEmail ?? null,
    enforceSso: Boolean(r.enforceSso),
    matrix: Array.isArray(r.matrix) ? r.matrix : [],
  };
}

export async function loadSsoEnforcement(claimedEmail?: string | null): Promise<SsoEnforcementView> {
  const r = fromWire<Partial<SsoEnforcementView>>(
    (await invoke<unknown>('check_sso_enforcement', { claimed_email: claimedEmail ?? null })) ?? {},
  );
  return {
    enforced: Boolean(r.enforced),
    hasValidSession: Boolean(r.hasValidSession),
    satisfied: Boolean(r.satisfied),
    reason: r.reason ?? '',
  };
}

export async function createGatewayKey(input: {
  name: string;
  scopes?: string[] | null;
  tokenBudget?: number | null;
  rateLimitPerMin?: number | null;
  claimedEmail?: string | null;
  /** Optional approval artifact carried by production promotion requests.
   *  Sent as snake_case IPC args; all fields are optional for older callers. */
  intake_id?: string | null;
  approval_json?: string | null;
  namespace?: string | null;
  retention_days?: number | null;
}): Promise<GatewayKeyCreatedView> {
  return fromWire<GatewayKeyCreatedView>(
    await invoke<unknown>('gateway_create_client_key', wireArgs({
      name: input.name,
      scopes: input.scopes ?? null,
      tokenBudget: input.tokenBudget ?? null,
      rateLimitPerMin: input.rateLimitPerMin ?? null,
      claimedEmail: input.claimedEmail ?? null,
      intakeId: input.intake_id ?? null,
      approvalJson: input.approval_json ?? null,
      namespace: input.namespace ?? null,
      retentionDays: input.retention_days ?? null,
    })),
  );
}

export async function listGatewayKeys(claimedEmail?: string | null): Promise<GatewayKeyInfoView[]> {
  const raw = await invoke<unknown>('gateway_list_client_keys', { claimed_email: claimedEmail ?? null });
  const rows = Array.isArray(raw) ? raw : [];
  return rows.map((row) => {
    const r = fromWire<Partial<GatewayKeyInfoView>>(row);
    return {
      id: r.id ?? '',
      name: r.name ?? '',
      keyPrefix: r.keyPrefix ?? '',
      scopes: Array.isArray(r.scopes) ? r.scopes : [],
      tokenBudget: r.tokenBudget ?? null,
      tokensUsed: typeof r.tokensUsed === 'number' ? r.tokensUsed : 0,
      rateLimitPerMin: r.rateLimitPerMin ?? null,
      createdAt: r.createdAt ?? '',
      revokedAt: r.revokedAt ?? null,
    };
  });
}

export async function revokeGatewayKey(id: string, claimedEmail?: string | null): Promise<void> {
  await invoke('gateway_revoke_client_key', wireArgs({ id, claimedEmail: claimedEmail ?? null }));
}

export async function loadGatewayUsage(claimedEmail?: string | null): Promise<GatewayUsageView> {
  const r = fromWire<Partial<GatewayUsageView>>(
    (await invoke<unknown>('gateway_usage', { claimed_email: claimedEmail ?? null })) ?? {},
  );
  return {
    totalTokensUsed: typeof r.totalTokensUsed === 'number' ? r.totalTokensUsed : 0,
    keys: Array.isArray(r.keys) ? r.keys : [],
  };
}

export async function loadEgressSnapshot(): Promise<EgressPolicyView> {
  return normalizeEgress(await invoke<unknown>('egress_snapshot'));
}

export async function saveEgressPolicy(policy: EgressPolicyView): Promise<void> {
  await invoke('set_egress_policy', wireArgs({ policy: toWire(policy) }));
}

export async function isEgressAllowed(url: string): Promise<boolean> {
  return Boolean(await invoke<unknown>('check_egress_allowed', { url }));
}

export type FleetTaskStatusView = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface FleetTaskView {
  id: string;
  title: string;
  prompt: string;
  status: FleetTaskStatusView;
  assignedNode: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  result: string | null;
  error: string | null;
  attempts: number;
  maxAttempts: number;
}

export interface FleetTaskStatsView {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  total: number;
}

function normalizeFleetTask(raw: unknown): FleetTaskView {
  const r = fromWire<Partial<FleetTaskView>>(raw ?? {});
  return {
    id: r.id ?? '',
    title: r.title ?? '',
    prompt: r.prompt ?? '',
    status: r.status ?? 'queued',
    assignedNode: r.assignedNode ?? null,
    createdBy: r.createdBy ?? '',
    createdAt: r.createdAt ?? '',
    updatedAt: r.updatedAt ?? '',
    result: r.result ?? null,
    error: r.error ?? null,
    attempts: typeof r.attempts === 'number' ? r.attempts : 0,
    maxAttempts: typeof r.maxAttempts === 'number' ? r.maxAttempts : 3,
  };
}

export async function fleetList(status: string | null = null, limit: number | null = null): Promise<FleetTaskView[]> {
  const raw = await invoke<unknown>('fleet_list_tasks', { status, limit });
  return (Array.isArray(raw) ? raw : []).map(normalizeFleetTask);
}

export async function fleetStats(): Promise<FleetTaskStatsView> {
  const r = fromWire<Partial<FleetTaskStatsView>>((await invoke<unknown>('fleet_task_stats')) ?? {});
  return {
    queued: r.queued ?? 0,
    running: r.running ?? 0,
    completed: r.completed ?? 0,
    failed: r.failed ?? 0,
    cancelled: r.cancelled ?? 0,
    total: r.total ?? 0,
  };
}

export async function fleetCreate(input: {
  title: string;
  prompt: string;
  createdBy: string;
  maxAttempts?: number | null;
}): Promise<FleetTaskView> {
  return normalizeFleetTask(await invoke<unknown>('fleet_create_task', wireArgs({
    title: input.title,
    prompt: input.prompt,
    createdBy: input.createdBy,
    maxAttempts: input.maxAttempts ?? null,
  })));
}

export async function fleetClaim(node: string, actor: string): Promise<FleetTaskView | null> {
  const raw = await invoke<unknown>('fleet_claim_task', wireArgs({ node, actor }));
  return raw ? normalizeFleetTask(raw) : null;
}

export async function fleetComplete(id: string, result: string, actor: string): Promise<FleetTaskView> {
  return normalizeFleetTask(await invoke<unknown>('fleet_complete_task', wireArgs({ id, result, actor })));
}

export async function fleetFail(id: string, error: string, actor: string): Promise<FleetTaskView> {
  return normalizeFleetTask(await invoke<unknown>('fleet_fail_task', wireArgs({ id, error, actor })));
}

export async function fleetCancel(id: string, actor: string): Promise<FleetTaskView> {
  return normalizeFleetTask(await invoke<unknown>('fleet_cancel_task', wireArgs({ id, actor })));
}

// ---------------------------------------------------------------------------
// OPERATE / ADOPT: GPU capacity pool (O3) and vertical starter kits (A5).
// ---------------------------------------------------------------------------

export interface PoolNodeView {
  id: string;
  name: string;
  vramGb: number;
  modelHashes: string[];
  healthy: boolean;
  lastSeen: string;
}

export interface PoolJobView {
  id: string;
  kind: string;
  modelHash: string;
  estimatedVram: number;
  nodeId: string;
  status: string;
  tokens: number;
  seconds: number;
  department: string | null;
  createdBy: string;
  createdAt: string;
}

export interface DepartmentChargebackView {
  department: string;
  tokens: number;
  seconds: number;
  events: number;
}

export interface PoolStatsView {
  nodeCount: number;
  healthyNodes: number;
  totalVramGb: number;
  scheduledJobs: number;
  usageEvents: number;
  totalTokens: number;
  totalSeconds: number;
  chargeback: DepartmentChargebackView[];
}

function normalizePoolNode(raw: unknown): PoolNodeView {
  const r = fromWire<Partial<PoolNodeView>>(raw ?? {});
  return {
    id: r.id ?? '',
    name: r.name ?? '',
    vramGb: typeof r.vramGb === 'number' ? r.vramGb : 0,
    modelHashes: Array.isArray(r.modelHashes) ? r.modelHashes : [],
    healthy: Boolean(r.healthy),
    lastSeen: r.lastSeen ?? '',
  };
}

function normalizePoolJob(raw: unknown): PoolJobView {
  const r = fromWire<Partial<PoolJobView>>(raw ?? {});
  return {
    id: r.id ?? '',
    kind: r.kind ?? '',
    modelHash: r.modelHash ?? '',
    estimatedVram: typeof r.estimatedVram === 'number' ? r.estimatedVram : 0,
    nodeId: r.nodeId ?? '',
    status: r.status ?? '',
    tokens: typeof r.tokens === 'number' ? r.tokens : 0,
    seconds: typeof r.seconds === 'number' ? r.seconds : 0,
    department: r.department ?? null,
    createdBy: r.createdBy ?? '',
    createdAt: r.createdAt ?? '',
  };
}

export async function gpuPoolListNodes(): Promise<PoolNodeView[]> {
  const raw = await invoke<unknown>('gpu_pool_list_nodes');
  return (Array.isArray(raw) ? raw : []).map(normalizePoolNode);
}

export async function gpuPoolRegisterNode(input: {
  name: string;
  vramGb: number;
  modelHashes?: string[];
  createdBy: string;
}): Promise<PoolNodeView> {
  return normalizePoolNode(await invoke<unknown>('gpu_pool_register_node', wireArgs({
    name: input.name,
    vramGb: input.vramGb,
    modelHashes: input.modelHashes ?? [],
    createdBy: input.createdBy,
  })));
}

export async function gpuPoolHeartbeat(input: {
  nodeId: string;
  modelHashes?: string[] | null;
  vramGb?: number | null;
  createdBy: string;
}): Promise<PoolNodeView> {
  return normalizePoolNode(await invoke<unknown>('gpu_pool_heartbeat', wireArgs({
    nodeId: input.nodeId,
    modelHashes: input.modelHashes ?? null,
    vramGb: input.vramGb ?? null,
    createdBy: input.createdBy,
  })));
}

export async function gpuPoolVerifyModelSync(nodeId: string, expectedHashes: string[]): Promise<string[]> {
  const raw = await invoke<unknown>('gpu_pool_verify_model_sync', { node_id: nodeId, expected_hashes: expectedHashes });
  return Array.isArray(raw) ? raw.map((h) => String(h)) : [];
}

export async function gpuPoolScheduleJob(input: {
  modelHash: string;
  estimatedVram: number;
  createdBy: string;
}): Promise<PoolJobView> {
  return normalizePoolJob(await invoke<unknown>('gpu_pool_schedule_job', wireArgs(input)));
}

export async function gpuPoolRecordUsage(input: {
  nodeId: string;
  tokens: number;
  seconds: number;
  department: string;
  createdBy: string;
}): Promise<PoolJobView> {
  return normalizePoolJob(await invoke<unknown>('gpu_pool_record_usage', wireArgs(input)));
}

export async function gpuPoolStats(): Promise<PoolStatsView> {
  const r = fromWire<Partial<PoolStatsView>>((await invoke<unknown>('gpu_pool_stats')) ?? {});
  return {
    nodeCount: r.nodeCount ?? 0,
    healthyNodes: r.healthyNodes ?? 0,
    totalVramGb: typeof r.totalVramGb === 'number' ? r.totalVramGb : 0,
    scheduledJobs: r.scheduledJobs ?? 0,
    usageEvents: r.usageEvents ?? 0,
    totalTokens: r.totalTokens ?? 0,
    totalSeconds: typeof r.totalSeconds === 'number' ? r.totalSeconds : 0,
    chargeback: Array.isArray(r.chargeback) ? r.chargeback : [],
  };
}

export interface StarterKitView {
  id: string;
  name: string;
  vertical: string;
  description: string;
  models: string[];
  mcpServers: string[];
  /** Copied verbatim — policy keys are user-defined and must not be rewritten. */
  policy: Record<string, unknown>;
  complianceControls: string[];
}

export interface StarterKitApplyView {
  kitId: string;
  workspace: string;
  path: string;
  appliedBy: string;
  appliedAt: string;
  checklist: string[];
  created: boolean;
}

function normalizeStarterKit(raw: unknown): StarterKitView {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const policy = (obj.policy ?? {}) as Record<string, unknown>;
  const rest = Object.fromEntries(Object.entries(obj).filter(([key]) => key !== 'policy'));
  const r = fromWire<Partial<StarterKitView>>(rest);
  return {
    id: r.id ?? '',
    name: r.name ?? '',
    vertical: r.vertical ?? '',
    description: r.description ?? '',
    models: Array.isArray(r.models) ? r.models : [],
    mcpServers: Array.isArray(r.mcpServers) ? r.mcpServers : [],
    policy,
    complianceControls: Array.isArray(r.complianceControls) ? r.complianceControls : [],
  };
}

export async function starterKitList(): Promise<StarterKitView[]> {
  const raw = await invoke<unknown>('starter_kit_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeStarterKit);
}

export async function starterKitApply(input: {
  workspace: string;
  kitId: string;
  force?: boolean;
  createdBy: string;
}): Promise<StarterKitApplyView> {
  const r = fromWire<Partial<StarterKitApplyView>>(await invoke<unknown>('starter_kit_apply', wireArgs({
    workspace: input.workspace,
    kitId: input.kitId,
    force: input.force ?? false,
    createdBy: input.createdBy,
  })));
  return {
    kitId: r.kitId ?? '',
    workspace: r.workspace ?? '',
    path: r.path ?? '',
    appliedBy: r.appliedBy ?? '',
    appliedAt: r.appliedAt ?? '',
    checklist: Array.isArray(r.checklist) ? r.checklist : [],
    created: Boolean(r.created),
  };
}

// ---------------------------------------------------------------------------
// Enterprise provisioning + evidence exports.
//
// Mirrors the wrappers in `lib/tauri.ts` but routes through the browser shim so
// the controls render in `npm run dev` and in the WDIO suite. Wire arguments
// stay snake_case to match the Rust command signatures.
// ---------------------------------------------------------------------------

export interface ScimStatusView {
  enabled: boolean;
  endpoint: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

function normalizeScimStatus(raw: unknown): ScimStatusView {
  const r = fromWire<Partial<ScimStatusView>>(raw ?? {});
  return {
    enabled: Boolean(r.enabled),
    endpoint: r.endpoint ?? null,
    lastSyncAt: r.lastSyncAt ?? null,
    lastError: r.lastError ?? null,
  };
}

export async function scimStatus(): Promise<ScimStatusView> {
  return normalizeScimStatus(await invoke<unknown>('scim_status'));
}

export async function scimSetEnabled(enabled: boolean): Promise<ScimStatusView> {
  const raw = await invoke<unknown>('scim_set_enabled', { enabled });
  return normalizeScimStatus(raw ?? { enabled });
}

export interface SbomDocView {
  path: string;
  sha256: string;
  componentCount: number;
  bomJson: string;
  status: string;
  generated: boolean;
}

/** Real SBOM generated from Cargo.lock by the `generate_sbom` command. */
export async function exportSbom(): Promise<SbomDocView> {
  const r = fromWire<Partial<SbomDocView>>((await invoke<unknown>('generate_sbom')) ?? {});
  return {
    path: r.path ?? '',
    sha256: r.sha256 ?? '',
    componentCount: typeof r.componentCount === 'number' ? r.componentCount : 0,
    bomJson: r.bomJson ?? '',
    status: r.status ?? '',
    generated: Boolean(r.generated),
  };
}

/** Rust writes the signed PDF at `out_path` and returns the written path. */
export async function exportPassportPdf(outPath: string): Promise<string> {
  return invoke<string>('generate_compliance_passport_pdf', { out_path: outPath });
}

/** TRACE/RATS/EAT bundle with the real signed receipt ledger. */
export async function exportTrace(): Promise<string> {
  return invoke<string>('export_trace_evidence');
}

export interface UsageAttestationView {
  generatedAt: string;
  period: string;
  attestationHash: string;
  signature: string;
  signingPublicKey: string;
  disclaimer: string;
  /** Untouched wire object — this is what gets saved as signed evidence. */
  raw: Record<string, unknown>;
}

/** Signed metering attestation for a billing period. */
export async function attestUsage(period?: string): Promise<UsageAttestationView> {
  const raw = (await invoke<unknown>('usage_attestation', {
    period: period ?? null,
    seat_price_cents_per_month: null,
  })) ?? {};
  const r = fromWire<Partial<UsageAttestationView>>(raw);
  return {
    generatedAt: r.generatedAt ?? '',
    period: r.period ?? '',
    attestationHash: r.attestationHash ?? '',
    signature: r.signature ?? '',
    signingPublicKey: r.signingPublicKey ?? '',
    disclaimer: r.disclaimer ?? '',
    raw: raw as Record<string, unknown>,
  };
}

export interface StarterKitDetailsView {
  kitId: string;
  readme: string;
  manifest: string;
  files: string[];
}

export async function starterKitDetails(kitId: string): Promise<StarterKitDetailsView> {
  const r = fromWire<Partial<StarterKitDetailsView>>(
    (await invoke<unknown>('starter_kit_details', { kit_id: kitId })) ?? {},
  );
  return {
    kitId: r.kitId ?? '',
    readme: r.readme ?? '',
    manifest: r.manifest ?? '',
    files: Array.isArray(r.files) ? r.files : [],
  };
}

// ---------------------------------------------------------------------------
// Custom evidence templates (ADOPT A6).
//
// Rust serializes the template structs in snake_case and the commands take
// snake_case arguments. These adapters convert to camelCase views for the UI;
// `data` sections are kept verbatim so live snapshot keys are never rewritten.
// ---------------------------------------------------------------------------

export interface EvidenceTemplateSectionView {
  key: string;
  title: string;
  source: string;
  control: string | null;
}

export interface EvidenceTemplateView {
  id: string;
  name: string;
  sectionsJson: string;
  createdBy: string;
  createdAt: string;
}

export interface RenderedSectionView {
  key: string;
  title: string;
  source: string;
  control: string | null;
  data: unknown;
}

export interface RenderedEvidenceTemplateView {
  templateId: string;
  templateName: string;
  generatedAt: string;
  sections: RenderedSectionView[];
}

function normalizeEvidenceTemplate(raw: unknown): EvidenceTemplateView {
  const r = fromWire<Partial<EvidenceTemplateView>>(raw ?? {});
  return {
    id: r.id ?? '',
    name: r.name ?? '',
    sectionsJson: r.sectionsJson ?? '[]',
    createdBy: r.createdBy ?? '',
    createdAt: r.createdAt ?? '',
  };
}

function normalizeRenderedTemplate(raw: unknown): RenderedEvidenceTemplateView {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const sections = Array.isArray(source.sections) ? source.sections : [];
  // Strip `data` before fromWire so snapshot payload keys keep their wire case.
  const header = fromWire<Partial<RenderedEvidenceTemplateView>>(
    Object.fromEntries(Object.entries(source).filter(([key]) => key !== 'sections')),
  );
  return {
    templateId: header.templateId ?? '',
    templateName: header.templateName ?? '',
    generatedAt: header.generatedAt ?? '',
    sections: sections.map((item) => {
      const section = fromWire<Partial<RenderedSectionView>>(item ?? {});
      return {
        key: section.key ?? '',
        title: section.title ?? '',
        source: section.source ?? '',
        control: section.control ?? null,
        data: (item as Record<string, unknown>)?.data ?? null,
      };
    }),
  };
}

export async function listEvidenceTemplates(): Promise<EvidenceTemplateView[]> {
  const raw = await invoke<unknown>('evidence_template_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeEvidenceTemplate);
}

export async function saveEvidenceTemplate(input: {
  id?: string | null;
  name: string;
  sectionsJson: string;
}): Promise<EvidenceTemplateView> {
  const raw = await invoke<unknown>('evidence_template_save', {
    id: input.id ?? null,
    name: input.name,
    sections_json: input.sectionsJson,
  });
  return normalizeEvidenceTemplate(raw);
}

export async function renderEvidenceTemplate(id: string): Promise<RenderedEvidenceTemplateView> {
  return normalizeRenderedTemplate(await invoke<unknown>('evidence_template_render', { id }));
}

export async function selectEvidenceTemplate(id: string | null): Promise<void> {
  await invoke<void>('evidence_template_select', { id });
}

export async function selectedEvidenceTemplate(): Promise<EvidenceTemplateView | null> {
  const raw = await invoke<unknown>('evidence_template_selected');
  return raw ? normalizeEvidenceTemplate(raw) : null;
}

export interface PdfVerificationView {
  valid: boolean;
  reason: string;
  trust: string;
}

/** Verify a passport PDF that was written to an on-disk path. */
export async function verifyPassportPdf(path: string): Promise<PdfVerificationView> {
  const r = fromWire<Partial<PdfVerificationView>>(
    (await invoke<unknown>('verify_passport_pdf', { path })) ?? {},
  );
  return {
    valid: Boolean(r.valid),
    reason: r.reason ?? '',
    trust: r.trust ?? '',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Product layer: intake / JIT / access reviews / NHI / discovery / bundles /
// evidence scheduling, plus the existing read commands used by the metrics
// dashboard. Command arguments are snake_case (the Rust declarations), and
// returned rows are normalised to camelCase views with fromWire.
// ─────────────────────────────────────────────────────────────────────────────

// — Use-case intake (risk tier + SLA state machine) —————————————————————

export interface IntakeRecordView {
  id: string;
  owner: string;
  useCase: string;
  dataClass: string;
  traffic: string;
  modelPreference: string;
  baselineJson: string;
  createdAt: string;
  tier: string | null;
  status: string;
  decisionReason: string | null;
  reviewJson: string | null;
  slaDueAt: string | null;
  updatedAt: string | null;
}

function normalizeIntake(raw: unknown): IntakeRecordView {
  const r = fromWire<Partial<IntakeRecordView>>(raw ?? {});
  return {
    id: r.id ?? '',
    owner: r.owner ?? '',
    useCase: r.useCase ?? '',
    dataClass: r.dataClass ?? 'internal',
    traffic: r.traffic ?? 'low',
    modelPreference: r.modelPreference ?? 'local',
    baselineJson: r.baselineJson ?? '{}',
    createdAt: r.createdAt ?? '',
    tier: r.tier ?? null,
    status: r.status ?? 'submitted',
    decisionReason: r.decisionReason ?? null,
    reviewJson: r.reviewJson ?? null,
    slaDueAt: r.slaDueAt ?? null,
    updatedAt: r.updatedAt ?? null,
  };
}

export async function intakeCreate(input: {
  owner: string;
  useCase: string;
  dataClass: string;
  traffic: string;
  modelPreference: string;
  baselineJson?: string;
}): Promise<IntakeRecordView> {
  return normalizeIntake(await invoke<unknown>('intake_create', wireArgs({
    owner: input.owner,
    use_case: input.useCase,
    data_class: input.dataClass,
    traffic: input.traffic,
    model_preference: input.modelPreference,
    baseline_json: input.baselineJson ?? '{}',
  })));
}

export async function intakeList(): Promise<IntakeRecordView[]> {
  const raw = await invoke<unknown>('intake_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeIntake);
}

/** Rust takes `tier` as a string (`tier1`/`tier2`/`tier3`); `1`/`2`/`3` are accepted too. */
export async function intakeTriage(id: string, tier: string | number): Promise<IntakeRecordView> {
  return normalizeIntake(await invoke<unknown>('intake_triage', { id, tier: String(tier) }));
}

/** Both triage and decide return the updated `UseCase` record, not a separate DTO. */
export async function intakeDecide(id: string, decision: string, reviewJson: string): Promise<IntakeRecordView> {
  return normalizeIntake(await invoke<unknown>('intake_decide', { id, decision, review_json: reviewJson }));
}

// — Just-in-time elevation —————————————————————————————————————————————————

export interface JitRequestView {
  id: string;
  resource: string;
  reason: string;
  requester: string;
  approver: string | null;
  durationMinutes: number;
  status: string;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

function normalizeJit(raw: unknown): JitRequestView {
  const r = fromWire<Partial<JitRequestView>>(raw ?? {});
  return {
    id: r.id ?? '',
    resource: r.resource ?? '',
    reason: r.reason ?? '',
    requester: r.requester ?? '',
    approver: r.approver ?? null,
    durationMinutes: typeof r.durationMinutes === 'number' ? r.durationMinutes : 0,
    status: r.status ?? 'pending',
    createdAt: r.createdAt ?? '',
    expiresAt: r.expiresAt ?? '',
    decidedAt: r.decidedAt ?? null,
  };
}

export async function jitRequest(input: {
  resource: string;
  reason: string;
  durationMinutes: number;
}): Promise<JitRequestView> {
  return normalizeJit(await invoke<unknown>('jit_request', wireArgs({
    resource: input.resource,
    reason: input.reason,
    duration_minutes: input.durationMinutes,
  })));
}

export async function jitApprove(id: string, approver: string): Promise<JitRequestView> {
  return normalizeJit(await invoke<unknown>('jit_approve', { id, approver }));
}

export async function jitList(): Promise<JitRequestView[]> {
  const raw = await invoke<unknown>('jit_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeJit);
}

// — Access-review campaigns ———————————————————————————————————————————————

export interface AccessReviewView {
  id: string;
  campaignName: string;
  createdBy: string;
  dueAt: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
}

export interface AutoRevokeResultView {
  campaignsClosed: number;
  assetsRevoked: number;
}

function normalizeAccessReview(raw: unknown): AccessReviewView {
  const r = fromWire<Partial<AccessReviewView>>(raw ?? {});
  return {
    id: r.id ?? '',
    campaignName: r.campaignName ?? '',
    createdBy: r.createdBy ?? '',
    dueAt: r.dueAt ?? '',
    status: r.status ?? 'open',
    createdAt: r.createdAt ?? '',
    completedAt: r.completedAt ?? null,
  };
}

export async function accessReviewCreate(campaignName: string, dueDays?: number | null): Promise<AccessReviewView> {
  return normalizeAccessReview(await invoke<unknown>('access_review_create', wireArgs({
    campaign_name: campaignName,
    due_days: dueDays ?? null,
  })));
}

export async function accessReviewList(): Promise<AccessReviewView[]> {
  const raw = await invoke<unknown>('access_review_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeAccessReview);
}

export async function accessReviewVote(id: string, decision: string): Promise<void> {
  await invoke('access_review_vote', { id, decision });
}

export async function accessReviewAutoRevoke(): Promise<AutoRevokeResultView> {
  const r = fromWire<Partial<AutoRevokeResultView>>(
    (await invoke<unknown>('access_review_auto_revoke')) ?? {},
  );
  return {
    campaignsClosed: r.campaignsClosed ?? 0,
    assetsRevoked: r.assetsRevoked ?? 0,
  };
}

// — Non-human identities —————————————————————————————————————————————————

export interface NhiAssetView {
  id: string;
  name: string;
  owner: string;
  purpose: string;
  expiresAt: string;
  status: string;
  createdAt: string;
  revokedAt: string | null;
}

function normalizeNhi(raw: unknown): NhiAssetView {
  const r = fromWire<Partial<NhiAssetView>>(raw ?? {});
  return {
    id: r.id ?? '',
    name: r.name ?? '',
    owner: r.owner ?? '',
    purpose: r.purpose ?? '',
    expiresAt: r.expiresAt ?? '',
    status: r.status ?? 'active',
    createdAt: r.createdAt ?? '',
    revokedAt: r.revokedAt ?? null,
  };
}

export async function nhiRegister(input: {
  name: string;
  owner: string;
  purpose: string;
  expiresAt: string;
}): Promise<NhiAssetView> {
  return normalizeNhi(await invoke<unknown>('nhi_register', wireArgs({
    name: input.name,
    owner: input.owner,
    purpose: input.purpose,
    expires_at: input.expiresAt,
  })));
}

export async function nhiList(): Promise<NhiAssetView[]> {
  const raw = await invoke<unknown>('nhi_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeNhi);
}

export async function nhiRevoke(id: string): Promise<NhiAssetView> {
  return normalizeNhi(await invoke<unknown>('nhi_revoke', { id }));
}

// — Endpoint discovery & deployment bundles ————————————————————————————————

export interface DiscoveredEndpointView {
  id: string;
  label: string;
  kind: string;
  address: string;
  reachable: boolean;
  detail: string | null;
}

export interface DiscoveryScanView {
  endpoints: DiscoveredEndpointView[];
  scannedAt: string;
}

/**
 * Rust returns `Vec<DiscoveryItem>` (kind/name/base_url/reachable/auth_hint)
 * with no scan timestamp. The older browser mock returned an object with
 * `endpoints` and `scanned_at`; both shapes are accepted and normalised.
 */
export async function discoveryScan(): Promise<DiscoveryScanView> {
  const raw = await invoke<unknown>('discovery_scan');
  if (Array.isArray(raw)) {
    return {
      scannedAt: '',
      endpoints: raw.map((row) => {
        const r = fromWire<{
          kind?: string; name?: string; baseUrl?: string; reachable?: boolean; authHint?: string;
        }>(row);
        return {
          id: r.kind ?? '',
          label: r.name ?? '',
          kind: r.kind ?? '',
          address: r.baseUrl ?? '',
          reachable: Boolean(r.reachable),
          detail: r.authHint ?? null,
        };
      }),
    };
  }
  const r = fromWire<Partial<DiscoveryScanView>>(raw ?? {});
  return {
    scannedAt: r.scannedAt ?? '',
    endpoints: (Array.isArray(r.endpoints) ? r.endpoints : []).map((endpoint) => ({
      id: endpoint.id ?? '',
      label: endpoint.label ?? '',
      kind: endpoint.kind ?? '',
      address: endpoint.address ?? '',
      reachable: Boolean(endpoint.reachable),
      detail: endpoint.detail ?? null,
    })),
  };
}

export interface BundleFileView {
  path: string;
  sha256: string;
  bytes: number;
}

export interface DeployBundleView {
  deploymentId: string;
  directory: string;
  target: string;
  manifestPath: string;
  files: BundleFileView[];
  /** Legacy browser-mock fields, kept optional so both shapes render. */
  intakeId?: string | null;
  path?: string | null;
  sha256?: string | null;
  createdAt?: string | null;
}

export async function deployBundleGenerate(intakeId: string, target: string): Promise<DeployBundleView> {
  const r = fromWire<Partial<DeployBundleView>>(
    (await invoke<unknown>('deploy_bundle_generate', { intake_id: intakeId, target })) ?? {},
  );
  return {
    deploymentId: r.deploymentId ?? r.intakeId ?? intakeId,
    directory: r.directory ?? r.path ?? '',
    target: r.target ?? target,
    manifestPath: r.manifestPath ?? '',
    files: (Array.isArray(r.files) ? r.files : []).map((file) => ({
      path: file.path ?? '',
      sha256: file.sha256 ?? '',
      bytes: typeof file.bytes === 'number' ? file.bytes : 0,
    })),
    intakeId: r.intakeId ?? null,
    path: r.path ?? null,
    sha256: r.sha256 ?? null,
    createdAt: r.createdAt ?? null,
  };
}

// — Scheduled evidence export & retention —————————————────────────────────────

export interface EvidenceExportScheduleView {
  id: string;
  format: string;
  intervalHours: number;
  recipient: string;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
}

export interface EvidenceRetentionPolicyView {
  months: number;
  legalHold: boolean;
  updatedAt: string;
  updatedBy: string;
}

function normalizeSchedule(raw: unknown): EvidenceExportScheduleView {
  const r = fromWire<Partial<EvidenceExportScheduleView>>(raw ?? {});
  return {
    id: r.id ?? '',
    format: r.format ?? 'json',
    intervalHours: typeof r.intervalHours === 'number' ? r.intervalHours : 0,
    recipient: r.recipient ?? '',
    enabled: Boolean(r.enabled),
    createdBy: r.createdBy ?? '',
    createdAt: r.createdAt ?? '',
  };
}

function normalizeRetention(raw: unknown): EvidenceRetentionPolicyView {
  const r = fromWire<Partial<EvidenceRetentionPolicyView>>(raw ?? {});
  return {
    months: typeof r.months === 'number' ? r.months : 6,
    legalHold: Boolean(r.legalHold),
    updatedAt: r.updatedAt ?? '',
    updatedBy: r.updatedBy ?? '',
  };
}

/** The backend derives the actor; it takes only format, interval and recipient. */
export async function evidenceScheduleExport(input: {
  format: string;
  intervalHours: number;
  recipient: string;
}): Promise<EvidenceExportScheduleView> {
  return normalizeSchedule(await invoke<unknown>('evidence_schedule_export', {
    format: input.format,
    interval_hours: input.intervalHours,
    recipient: input.recipient,
  }));
}

export async function evidenceScheduledList(): Promise<EvidenceExportScheduleView[]> {
  const raw = await invoke<unknown>('evidence_scheduled_list');
  return (Array.isArray(raw) ? raw : []).map(normalizeSchedule);
}

/**
 * `evidence_retention_policy` is a SETTER in the shipped backend (months,
 * legal_hold). There is no command to read the current policy, so views must
 * show an explicit gap rather than displaying a default as if it were live.
 */
export async function evidenceSetRetentionPolicy(input: {
  months: number;
  legalHold: boolean;
}): Promise<EvidenceRetentionPolicyView> {
  return normalizeRetention(await invoke<unknown>('evidence_retention_policy', {
    months: input.months,
    legal_hold: input.legalHold,
  }));
}

/**
 * No read command is registered, so this deliberately returns null rather than
 * guessing from a default. Views show an explicit "Not measured yet" gap.
 */
export async function evidenceRetentionPolicy(): Promise<EvidenceRetentionPolicyView | null> {
  return null;
}

// — Existing read commands used by the four-family metrics dashboard —————————

export interface UsageStatsView {
  totalCompletions: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalDurationMs: number;
  totalCostCents: number;
}

export interface UsageByMemberView {
  userId: string;
  completions: number;
  totalTokens: number;
  totalCostCents: number;
  lastActive: string | null;
}

export interface ChainVerificationView {
  checked: number;
  valid: boolean;
  failedIndexes: number[];
  rootHash: string;
  signatureValid: boolean;
}

export interface ClusterMetricView {
  name: string;
  value: number;
  [key: string]: unknown;
}

export interface HostHealthView {
  running: boolean;
  addr: string | null;
  port: number;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export async function loadUsageStats(query?: {
  userId?: string | null;
  modelName?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  limit?: number | null;
}): Promise<UsageStatsView> {
  const r = fromWire<Partial<UsageStatsView>>(
    (await invoke<unknown>('get_usage_stats', { query: query ? wireArgs(query) : null })) ?? {},
  );
  return {
    totalCompletions: num(r.totalCompletions),
    totalPromptTokens: num(r.totalPromptTokens),
    totalCompletionTokens: num(r.totalCompletionTokens),
    totalTokens: num(r.totalTokens),
    totalDurationMs: num(r.totalDurationMs),
    totalCostCents: num(r.totalCostCents),
  };
}

export async function loadUsageByMember(): Promise<UsageByMemberView[]> {
  const raw = await invoke<unknown>('get_usage_by_member');
  return (Array.isArray(raw) ? raw : []).map((row) => {
    const r = fromWire<Partial<UsageByMemberView>>(row);
    return {
      userId: r.userId ?? '',
      completions: num(r.completions),
      totalTokens: num(r.totalTokens),
      totalCostCents: num(r.totalCostCents),
      lastActive: r.lastActive ?? null,
    };
  });
}

export async function verifyChain(): Promise<ChainVerificationView> {
  const r = fromWire<Partial<ChainVerificationView>>((await invoke<unknown>('verify_audit_chain')) ?? {});
  return {
    checked: num(r.checked),
    valid: Boolean(r.valid),
    failedIndexes: Array.isArray(r.failedIndexes) ? r.failedIndexes.map((i) => Number(i)) : [],
    rootHash: r.rootHash ?? '',
    signatureValid: Boolean(r.signatureValid),
  };
}

export async function loadClusterMetrics(): Promise<ClusterMetricView[]> {
  const raw = await invoke<unknown>('get_cluster_metrics');
  return (Array.isArray(raw) ? raw : []).map((row) => fromWire<ClusterMetricView>(row));
}

/** `health` in the plan maps to the shipped host-health command. */
export async function loadHealth(): Promise<HostHealthView> {
  const r = fromWire<Partial<HostHealthView>>((await invoke<unknown>('get_team_host_status')) ?? {});
  return {
    running: Boolean(r.running),
    addr: r.addr ?? null,
    port: num(r.port, 9876),
  };
}

// The following existing commands are wrapped here (rather than imported from
// lib/tauri.ts, which calls @tauri-apps/api/core directly) so admin views also
// work in the browser console through tauriInvoke's mock routing.

export interface TeamMemberView {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member' | 'viewer';
  status: string;
}

export async function loadTeamMembers(): Promise<TeamMemberView[]> {
  const raw = await invoke<unknown>('list_team_members');
  return (Array.isArray(raw) ? raw : []).map((row) => {
    const r = fromWire<Partial<TeamMemberView>>(row);
    return {
      id: r.id ?? '',
      email: r.email ?? '',
      name: r.name ?? '',
      role: r.role ?? 'viewer',
      status: r.status ?? '',
    };
  });
}

export interface ProviderView {
  id: string;
  kind: string;
  kindLabel: string;
  dataClass: string;
  model: string;
}

export async function loadProviders(): Promise<ProviderView[]> {
  const raw = await invoke<unknown>('provider_list');
  return (Array.isArray(raw) ? raw : []).map((row) => {
    const r = fromWire<Partial<ProviderView>>(row);
    return {
      id: r.id ?? '',
      kind: r.kind ?? '',
      kindLabel: r.kindLabel ?? '',
      dataClass: r.dataClass ?? '',
      model: r.model ?? '',
    };
  });
}

export async function probeProvider(id: string): Promise<boolean> {
  return Boolean(await invoke<unknown>('provider_health', { id }));
}
