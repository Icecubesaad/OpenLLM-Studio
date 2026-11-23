/**
 * Derivations for the four-family metrics dashboard.
 *
 * This module owns the adapters for the telemetry sources added for metrics
 * coverage plus the pure math that turns them into honest values. Every
 * loader returns `null` when a command genuinely produced no usable data:
 * a missing source is never silently turned into zero.
 */
import { invoke } from '../../lib/tauriInvoke';
import {
  fromWire,
  type ChainVerificationView,
  type IntakeRecordView,
  type JitRequestView,
  type NhiAssetView,
  type PoolNodeView,
  type PoolStatsView,
  type TeamMemberView,
  type UsageStatsView,
} from '../../lib/enterpriseIpc';

export interface AiPercentilesView {
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

/** Wire view of `ai_metrics_snapshot` (snake_case on the Rust side). */
export interface AiMetricsView {
  inferenceSamples: number;
  gatewayRequests: number;
  gatewayTokens: number;
  ttft: AiPercentilesView;
  itl: AiPercentilesView;
  cacheHitRate: number | null;
  errorRate: number | null;
  exceptionRate: number | null;
  tokensPerSecond: number | null;
}

/** Wire view of `get_team_billing_stats` (only the fields metrics need). */
export interface TeamBillingStatsView {
  period: string;
  seats: number;
  activeUsers: number;
  totalCompletions: number;
  totalTokens: number;
  estimatedCostCents: number;
  seatCostCents: number;
  totalDueCents: number;
}

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const nullableNum = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function percentiles(raw: unknown): AiPercentilesView {
  const p = fromWire<Partial<AiPercentilesView>>(raw ?? {});
  return { p50: nullableNum(p.p50), p95: nullableNum(p.p95), p99: nullableNum(p.p99) };
}

export function normalizeAiMetrics(raw: unknown): AiMetricsView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = fromWire<Partial<AiMetricsView>>(raw);
  return {
    inferenceSamples: num(r.inferenceSamples),
    gatewayRequests: num(r.gatewayRequests),
    gatewayTokens: num(r.gatewayTokens),
    ttft: percentiles((raw as Record<string, unknown>).ttft),
    itl: percentiles((raw as Record<string, unknown>).itl),
    cacheHitRate: nullableNum(r.cacheHitRate),
    errorRate: nullableNum(r.errorRate),
    exceptionRate: nullableNum(r.exceptionRate),
    tokensPerSecond: nullableNum(r.tokensPerSecond),
  };
}

export function normalizeBillingStats(raw: unknown): TeamBillingStatsView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = fromWire<Partial<TeamBillingStatsView>>(raw);
  return {
    period: r.period ?? '',
    seats: num(r.seats),
    activeUsers: num(r.activeUsers),
    totalCompletions: num(r.totalCompletions),
    totalTokens: num(r.totalTokens),
    estimatedCostCents: num(r.estimatedCostCents),
    seatCostCents: num(r.seatCostCents),
    totalDueCents: num(r.totalDueCents),
  };
}

function rows<T>(raw: unknown): T[] | null {
  if (!Array.isArray(raw)) return null;
  return raw as T[];
}

/** Current billing period in the `YYYY-MM` shape Rust expects. */
export function currentBillingPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export async function loadAiMetrics(): Promise<AiMetricsView | null> {
  return normalizeAiMetrics(await invoke<unknown>('ai_metrics_snapshot'));
}

export async function loadTeamBillingStats(): Promise<TeamBillingStatsView | null> {
  return normalizeBillingStats(await invoke<unknown>('get_team_billing_stats', {
    period: currentBillingPeriod(),
    seat_price_cents_per_month: null,
  }));
}

export async function loadIntakeRecords(): Promise<IntakeRecordView[] | null> {
  return rows<IntakeRecordView>(await invoke<unknown>('intake_list'));
}

export async function loadJitRequests(): Promise<JitRequestView[] | null> {
  return rows<JitRequestView>(await invoke<unknown>('jit_list'));
}

export async function loadNhiAssets(): Promise<NhiAssetView[] | null> {
  return rows<NhiAssetView>(await invoke<unknown>('nhi_list'));
}

export async function loadGpuPoolNodes(): Promise<PoolNodeView[] | null> {
  return rows<PoolNodeView>(await invoke<unknown>('gpu_pool_list_nodes'));
}

export async function loadTeamMembers(): Promise<TeamMemberView[] | null> {
  return rows<TeamMemberView>(await invoke<unknown>('list_team_members'));
}

// ── Pure derivations ───────────────────────────────────────────────────────

/** Lifetime metered tokens divided by the billed user population. */
export function tokensPerUser(
  usage: UsageStatsView | null,
  billing: TeamBillingStatsView | null,
): number | null {
  if (!usage || !billing || billing.activeUsers <= 0) return null;
  return usage.totalTokens / billing.activeUsers;
}

/**
 * VRAM occupancy: registered VRAM on nodes that report loaded models over all
 * registered VRAM. A real capacity proxy from `gpu_pool_stats` +
 * `gpu_pool_list_nodes`, not a fabricated busy-time ratio.
 */
export function gpuUtilisation(
  pool: PoolStatsView | null,
  nodes: PoolNodeView[] | null,
): number | null {
  if (!pool || !nodes || nodes.length === 0 || pool.totalVramGb <= 0) return null;
  const occupied = nodes
    .filter((node) => node.modelHashes.length > 0 && node.healthy)
    .reduce((sum, node) => sum + node.vramGb, 0);
  return Math.min(occupied / pool.totalVramGb, 1);
}

/** Verified receipts vs approved intakes, capped at 100% (coverage proxy). */
export function evidenceCoverage(
  chain: ChainVerificationView | null,
  intakes: IntakeRecordView[] | null,
): number | null {
  if (!chain || !intakes) return null;
  const approved = intakes.filter((row) => row.status.toLowerCase() === 'approved').length;
  if (approved === 0) return null;
  return Math.min(chain.checked, approved) / approved;
}

/** Metered spend in cents divided by approved use cases (the outcome count). */
export function costPerOutcome(
  billing: TeamBillingStatsView | null,
  intakes: IntakeRecordView[] | null,
): number | null {
  if (!billing || !intakes) return null;
  const approved = intakes.filter((row) => row.status.toLowerCase() === 'approved').length;
  if (approved === 0) return null;
  return billing.estimatedCostCents / approved;
}

/** Share of decided JIT elevation requests that were approved. */
export function jitShare(requests: JitRequestView[] | null): number | null {
  if (!requests) return null;
  const decided = requests.filter((row) => Boolean(row.decidedAt) && row.status !== 'pending');
  if (decided.length === 0) return null;
  const approved = decided.filter((row) => {
    const status = row.status.toLowerCase();
    return status === 'approved' || status === 'granted';
  }).length;
  return approved / decided.length;
}

/** Currently active non-human identities (revoked ones excluded). */
export function activeNhiCount(assets: NhiAssetView[] | null): number | null {
  if (!assets) return null;
  return assets.filter((row) => !row.revokedAt && row.status.toLowerCase() !== 'revoked').length;
}

export const toPercentText = (ratio: number | null, decimals = 1): string | null =>
  ratio === null ? null : `${(ratio * 100).toFixed(decimals)}%`;
