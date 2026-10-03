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

export async function finishOidc(code: string): Promise<SsoSessionView | null> {
  return normalizeSession(await invoke<unknown>('complete_oidc_auth', { code }));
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
