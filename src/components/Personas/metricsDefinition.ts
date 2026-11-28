/**
 * Definitions for the four metric families. Every row is either a value read
 * from a real local command (or derived from several real commands) or an
 * explicit "Not measured yet" with the reason. Research targets live in their
 * own column and are never presented as values.
 */
import type {
  ChainVerificationView,
  ClusterMetricView,
  GatewayKeyInfoView,
  GatewayUsageView,
  HostHealthView,
  IntakeRecordView,
  JitRequestView,
  NhiAssetView,
  PoolNodeView,
  PoolStatsView,
  TeamMemberView,
  UsageByMemberView,
  UsageStatsView,
} from '../../lib/enterpriseIpc';
import {
  activeNhiCount,
  costPerOutcome as deriveCostPerOutcome,
  evidenceCoverage as deriveEvidenceCoverage,
  gpuUtilisation,
  jitShare,
  tokensPerUser,
  type AiMetricsView,
  type TeamBillingStatsView,
} from './metricsModel';

export type MetricFamily = 'Adoption' | 'Governance' | 'Cost / ROI' | 'Operations';
export type SourceKey =
  | 'usageStats' | 'usageByMember' | 'gpuPoolStats' | 'chain' | 'clusterMetrics'
  | 'health' | 'gatewayKeys' | 'gatewayUsage' | 'aiMetrics' | 'billingStats'
  | 'intakeRecords' | 'jitRequests' | 'nhiAssets' | 'gpuPoolNodes' | 'teamMembers';

export interface Sources {
  usageStats: UsageStatsView | null;
  usageByMember: UsageByMemberView[] | null;
  gpuPoolStats: PoolStatsView | null;
  chain: ChainVerificationView | null;
  clusterMetrics: ClusterMetricView[] | null;
  health: HostHealthView | null;
  gatewayKeys: GatewayKeyInfoView[] | null;
  gatewayUsage: GatewayUsageView | null;
  errors: Partial<Record<SourceKey, string>>;
  /** New telemetry sources are optional so older callers keep type-checking. */
  aiMetrics?: AiMetricsView | null;
  billingStats?: TeamBillingStatsView | null;
  intakeRecords?: IntakeRecordView[] | null;
  jitRequests?: JitRequestView[] | null;
  nhiAssets?: NhiAssetView[] | null;
  gpuPoolNodes?: PoolNodeView[] | null;
  teamMembers?: TeamMemberView[] | null;
}

export type MetricValue =
  | { kind: 'measured'; text: string }
  | { kind: 'unmeasured'; why: string }
  | { kind: 'unavailable'; why: string };

export interface MetricDefinition {
  id: string;
  family: MetricFamily;
  name: string;
  definition: string;
  researchTarget: string | null;
  source: string;
  value: (sources: Sources) => MetricValue;
}

export const FAMILIES: MetricFamily[] = ['Adoption', 'Governance', 'Cost / ROI', 'Operations'];

const measured = (text: string): MetricValue => ({ kind: 'measured', text });
const unmeasured = (why: string): MetricValue => ({ kind: 'unmeasured', why });
const unavailable = (sources: Sources, key: SourceKey): MetricValue => ({
  kind: 'unavailable',
  why: sources.errors[key] ?? 'No data returned by this source.',
});

const percentText = (ratio: number, decimals = 0): string => `${(ratio * 100).toFixed(decimals)}%`;

const AI_NO_SAMPLES = 'No inference samples have been recorded by ai_metrics_record yet, so there is no percentile to report.';

function count(value: number | null | undefined, decimals = 0): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(safe);
}

export const METRIC_DEFINITIONS: MetricDefinition[] = [
  // ── Adoption ───────────────────────────────────────────────────────────────
  {
    id: 'wau',
    family: 'Adoption',
    name: 'Weekly active users',
    definition: 'Distinct people with at least one interaction in a seven-day window, divided by provisioned seats.',
    researchTarget: '≥70% of provisioned seats',
    source: 'get_usage_stats, get_usage_by_member',
    value: () => unmeasured('The shipped commands expose lifetime and current-period aggregates, not a seven-day activity bucket; a weekly figure would be invented.'),
  },
  {
    id: 'sessions-per-user',
    family: 'Adoption',
    name: 'Sessions per user per week',
    definition: 'Mean session count per active member in a seven-day window.',
    researchTarget: '≥3',
    source: 'get_usage_by_member',
    value: () => unmeasured('Member rows are lifetime aggregates without a week bucket, so a weekly mean cannot be derived honestly.'),
  },
  {
    id: 'active-members',
    family: 'Adoption',
    name: 'Members with recorded activity',
    definition: 'Distinct members with at least one recorded completion (lifetime).',
    researchTarget: null,
    source: 'get_usage_by_member',
    value: (s) => s.usageByMember
      ? measured(count(s.usageByMember.filter((member) => member.completions > 0).length))
      : unavailable(s, 'usageByMember'),
  },
  {
    id: 'interactions',
    family: 'Adoption',
    name: 'Recorded interactions',
    definition: 'Lifetime completions recorded by the local usage tracker.',
    researchTarget: null,
    source: 'get_usage_stats',
    value: (s) => s.usageStats ? measured(count(s.usageStats.totalCompletions)) : unavailable(s, 'usageStats'),
  },
  {
    id: 'power-users',
    family: 'Adoption',
    name: 'Power users',
    definition: 'Share of the population above an agreed activity threshold.',
    researchTarget: '15–20% of population',
    source: 'get_usage_by_member',
    value: () => unmeasured('No agreed activity threshold or population baseline is available, so any percentage would be invented.'),
  },
  {
    id: 'shadow-ai',
    family: 'Adoption',
    name: 'Shadow-AI rate',
    definition: 'Share of AI traffic that bypasses the approved gateway.',
    researchTarget: '3–4% considered healthy',
    source: 'none',
    value: () => unmeasured('No egress or DNS traffic telemetry exists. egress_snapshot is a policy snapshot, not a traffic measurement; this is genuinely impossible without network data.'),
  },

  // ── Governance ─────────────────────────────────────────────────────────────
  {
    id: 'chain-verification',
    family: 'Governance',
    name: 'Audit-chain verification',
    definition: 'Result of verifying the local hash-chained, signed receipt ledger.',
    researchTarget: null,
    source: 'verify_audit_chain',
    value: (s) => s.chain
      ? measured(s.chain.valid ? `Valid (${count(s.chain.checked)} checked)` : `Failed (${count(s.chain.checked)} checked)`)
      : unavailable(s, 'chain'),
  },
  {
    id: 'verified-receipts',
    family: 'Governance',
    name: 'Verified receipts',
    definition: 'Number of receipt rows checked by the last verification run.',
    researchTarget: null,
    source: 'verify_audit_chain',
    value: (s) => s.chain ? measured(count(s.chain.checked)) : unavailable(s, 'chain'),
  },
  {
    id: 'evidence-coverage',
    family: 'Governance',
    name: 'Evidence coverage',
    definition: 'Coverage proxy: verified receipts divided by approved use cases (capped at 100%). There is no per-workflow receipt join.',
    researchTarget: 'Track (no numeric research target)',
    source: 'verify_audit_chain, intake_list',
    value: (s) => {
      if (!s.chain) return unavailable(s, 'chain');
      if (!s.intakeRecords) return unavailable(s, 'intakeRecords');
      const ratio = deriveEvidenceCoverage(s.chain, s.intakeRecords);
      if (ratio === null) return unmeasured('No approved use cases are on record, so the coverage denominator is zero.');
      return measured(`${percentText(ratio)} (proxy: ${count(s.chain.checked)} receipts / approved intakes)`);
    },
  },
  {
    id: 'jit-share',
    family: 'Governance',
    name: 'JIT elevation share',
    definition: 'Share of decided just-in-time elevation requests that were approved. Privileged actions are not otherwise instrumented.',
    researchTarget: 'Track (no numeric research target)',
    source: 'jit_list',
    value: (s) => {
      if (!s.jitRequests) return unavailable(s, 'jitRequests');
      const ratio = jitShare(s.jitRequests);
      if (ratio === null) return unmeasured('No decided JIT requests are on record, so the approval share has no denominator.');
      return measured(`${percentText(ratio)} of decided JIT grants approved`);
    },
  },
  {
    id: 'nhi-count',
    family: 'Governance',
    name: 'Active non-human identities',
    definition: 'Registered machine and service identities that have not been revoked.',
    researchTarget: 'Track (no numeric research target)',
    source: 'nhi_list',
    value: (s) => s.nhiAssets ? measured(count(activeNhiCount(s.nhiAssets))) : unavailable(s, 'nhiAssets'),
  },
  {
    id: 'inventory-completeness',
    family: 'Governance',
    name: 'Inventory completeness',
    definition: 'Share of assets with both an SBOM and a Compliance Passport.',
    researchTarget: 'All assets (no numeric research target)',
    source: 'generate_sbom, generate_compliance_passport',
    value: () => unmeasured('No asset inventory rollup joins SBOM and passport documents, so this cannot be computed from the shipped commands.'),
  },
  {
    id: 'mttrv',
    family: 'Governance',
    name: 'MTTRv (time to revoke / verify)',
    definition: 'Mean elapsed time from a revoke or verification request to its recorded decision.',
    researchTarget: '<30 min',
    source: 'gateway_revoke_client_key',
    value: () => unmeasured('Revoke/verification decision timestamps are not recorded as a timing series, so a mean cannot be computed.'),
  },
  {
    id: 'evidence-hours',
    family: 'Governance',
    name: 'Evidence hours',
    definition: 'Manual evidence hours avoided after automation, measured against a captured before/after baseline.',
    researchTarget: 'Research estimate only: 200–400 manual → 20–40 automated hours (not this installation)',
    source: 'evidence templates (baseline required)',
    value: () => unmeasured('No before/after baseline is stored. The 200–400 → 20–40 hours figure is a published research estimate, NOT a current value for this installation.'),
  },
  {
    id: 'gateway-keys',
    family: 'Governance',
    name: 'Gateway keys issued',
    definition: 'Client keys currently present in the local gateway record, including revoked keys.',
    researchTarget: null,
    source: 'gateway_list_client_keys',
    value: (s) => s.gatewayKeys ? measured(count(s.gatewayKeys.length)) : unavailable(s, 'gatewayKeys'),
  },

  // ── Cost / ROI ─────────────────────────────────────────────────────────────
  {
    id: 'gpu-capacity',
    family: 'Cost / ROI',
    name: 'GPU pool capacity',
    definition: 'Total VRAM registered in the local capacity pool.',
    researchTarget: null,
    source: 'gpu_pool_stats',
    value: (s) => s.gpuPoolStats ? measured(`${count(s.gpuPoolStats.totalVramGb)} GB`) : unavailable(s, 'gpuPoolStats'),
  },
  {
    id: 'gpu-utilisation',
    family: 'Cost / ROI',
    name: 'GPU utilisation',
    definition: 'VRAM occupancy proxy: registered VRAM on healthy nodes reporting loaded models, divided by all registered VRAM.',
    researchTarget: '≥50%',
    source: 'gpu_pool_stats, gpu_pool_list_nodes',
    value: (s) => {
      if (!s.gpuPoolStats) return unavailable(s, 'gpuPoolStats');
      if (!s.gpuPoolNodes) return unavailable(s, 'gpuPoolNodes');
      const ratio = gpuUtilisation(s.gpuPoolStats, s.gpuPoolNodes);
      if (ratio === null) return unmeasured('The pool reports no healthy nodes with loaded models, so VRAM occupancy cannot be computed.');
      return measured(`${percentText(ratio)} VRAM occupied`);
    },
  },
  {
    id: 'cache-hit-rate',
    family: 'Cost / ROI',
    name: 'Cache hit rate',
    definition: 'Share of recorded inference samples that served a prefix-cache hit.',
    researchTarget: '50–80%',
    source: 'ai_metrics_snapshot',
    value: (s) => {
      if (!s.aiMetrics) return unavailable(s, 'aiMetrics');
      if (s.aiMetrics.cacheHitRate === null) return unmeasured(AI_NO_SAMPLES);
      return measured(percentText(s.aiMetrics.cacheHitRate));
    },
  },
  {
    id: 'cost-per-outcome',
    family: 'Cost / ROI',
    name: 'Cost per successful outcome',
    definition: 'Metered spend in cents divided by approved use cases (the business-outcome count).',
    researchTarget: 'Trend down (no numeric target)',
    source: 'get_team_billing_stats, intake_list',
    value: (s) => {
      if (!s.billingStats) return unavailable(s, 'billingStats');
      if (!s.intakeRecords) return unavailable(s, 'intakeRecords');
      const value = deriveCostPerOutcome(s.billingStats, s.intakeRecords);
      if (value === null) return unmeasured('No approved use cases are on record, so attributed spend has no outcome denominator.');
      return measured(`${count(value, 2)} cents per approved use case`);
    },
  },
  {
    id: 'payback',
    family: 'Cost / ROI',
    name: 'Payback period',
    definition: 'Implementation and run cost recovered by measured savings.',
    researchTarget: '13–24 months',
    source: 'none',
    value: () => unmeasured('No runtime source. The readiness calculator takes this as user input, not telemetry; finance data is genuinely required.'),
  },
  {
    id: 'tokens-per-user',
    family: 'Cost / ROI',
    name: 'Tokens per user',
    definition: 'Lifetime metered tokens divided by the active-user population of the current billing period.',
    researchTarget: 'Track (no numeric research target)',
    source: 'get_usage_stats, get_team_billing_stats',
    value: (s) => {
      if (!s.usageStats) return unavailable(s, 'usageStats');
      if (!s.billingStats) return unavailable(s, 'billingStats');
      const value = tokensPerUser(s.usageStats, s.billingStats);
      if (value === null) return unmeasured('The billing period reports no active users, so tokens per user has no denominator.');
      return measured(count(value));
    },
  },
  {
    id: 'token-spend',
    family: 'Cost / ROI',
    name: 'Recorded token spend',
    definition: 'Lifetime cost reported by the local usage tracker.',
    researchTarget: null,
    source: 'get_usage_stats',
    value: (s) => s.usageStats ? measured(`${count(s.usageStats.totalCostCents, 2)} cents`) : unavailable(s, 'usageStats'),
  },

  // ── Operations ─────────────────────────────────────────────────────────────
  {
    id: 'gateway-host',
    family: 'Operations',
    name: 'Gateway host',
    definition: 'Whether the local team gateway host is running.',
    researchTarget: null,
    source: 'get_team_host_status (health)',
    value: (s) => s.health ? measured(s.health.running ? 'Running' : 'Stopped') : unavailable(s, 'health'),
  },
  {
    id: 'cluster-telemetry',
    family: 'Operations',
    name: 'Cluster telemetry',
    definition: 'Number of live metric series reported by cluster workers.',
    researchTarget: null,
    source: 'get_cluster_metrics',
    value: (s) => {
      if (!s.clusterMetrics) return unavailable(s, 'clusterMetrics');
      if (s.clusterMetrics.length === 0) return unmeasured('The shipped get_cluster_metrics command returns no rows, so there is no worker telemetry to report.');
      return measured(count(s.clusterMetrics.length));
    },
  },
  {
    id: 'ttft-p99',
    family: 'Operations',
    name: 'TTFT P99',
    definition: '99th percentile time to first token across recorded inference samples.',
    researchTarget: '300 ms chat / 400 ms RAG',
    source: 'ai_metrics_snapshot',
    value: (s) => {
      if (!s.aiMetrics) return unavailable(s, 'aiMetrics');
      if (s.aiMetrics.ttft.p99 === null) return unmeasured(AI_NO_SAMPLES);
      return measured(`${count(s.aiMetrics.ttft.p99)} ms`);
    },
  },
  {
    id: 'itl-p99',
    family: 'Operations',
    name: 'ITL P99',
    definition: '99th percentile inter-token latency across recorded inference samples.',
    researchTarget: 'Track (no numeric research target)',
    source: 'ai_metrics_snapshot',
    value: (s) => {
      if (!s.aiMetrics) return unavailable(s, 'aiMetrics');
      if (s.aiMetrics.itl.p99 === null) return unmeasured(AI_NO_SAMPLES);
      return measured(`${count(s.aiMetrics.itl.p99)} ms`);
    },
  },
  {
    id: 'error-rate',
    family: 'Operations',
    name: 'Inference error rate',
    definition: 'Share of recorded inference samples that ended in an error.',
    researchTarget: '<5%',
    source: 'ai_metrics_snapshot',
    value: (s) => {
      if (!s.aiMetrics) return unavailable(s, 'aiMetrics');
      if (s.aiMetrics.errorRate === null) return unmeasured(AI_NO_SAMPLES);
      return measured(percentText(s.aiMetrics.errorRate));
    },
  },
  {
    id: 'exception-rate',
    family: 'Operations',
    name: 'Exception rate',
    definition: 'Share of recorded gateway requests that failed (egress denial or rejected approval).',
    researchTarget: '<5%',
    source: 'ai_metrics_snapshot',
    value: (s) => {
      if (!s.aiMetrics) return unavailable(s, 'aiMetrics');
      if (s.aiMetrics.exceptionRate === null) return unmeasured('No gateway requests have been recorded by ai_metrics_record_gateway_request yet.');
      return measured(percentText(s.aiMetrics.exceptionRate));
    },
  },
  {
    id: 'error-budget',
    family: 'Operations',
    name: 'Error budget / DORA',
    definition: 'Reliability budget and delivery-performance indicators.',
    researchTarget: 'Track (no numeric research target)',
    source: 'app_logging, get_crash_log',
    value: () => unmeasured('No pipeline joins crash logs and delivery events into a reliability series; this needs external delivery data.'),
  },
  {
    id: 'eval-thresholds',
    family: 'Operations',
    name: 'Eval thresholds',
    definition: 'Pass/fail state of each evaluation suite.',
    researchTarget: 'Pass per suite',
    source: 'evals directory (CI)',
    value: () => unmeasured('Evaluations run in CI and their run results are not exposed to the running app; no run data is available.'),
  },
];
