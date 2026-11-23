/**
 * Definitions for the four metric families. Every row is either a value read
 * from a real local command or an explicit "Not measured yet" with the reason.
 * Research targets live in their own column and are never presented as values.
 */
import type {
  ChainVerificationView,
  ClusterMetricView,
  GatewayKeyInfoView,
  GatewayUsageView,
  HostHealthView,
  PoolStatsView,
  UsageByMemberView,
  UsageStatsView,
} from '../../lib/enterpriseIpc';

export type MetricFamily = 'Adoption' | 'Governance' | 'Cost / ROI' | 'Operations';
export type SourceKey = 'usageStats' | 'usageByMember' | 'gpuPoolStats' | 'chain' | 'clusterMetrics' | 'health' | 'gatewayKeys' | 'gatewayUsage';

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
    value: () => unmeasured('No seven-day activity bucket and no provisioned-seat denominator are exposed. The shipped commands return lifetime aggregates only.'),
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
    value: () => unmeasured('No egress or DNS usage telemetry exists. egress_snapshot is a policy snapshot, not a traffic measurement.'),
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
    definition: 'Share of approved workflows that have at least one signed receipt.',
    researchTarget: 'Track (no numeric research target)',
    source: 'verify_audit_chain',
    value: () => unmeasured('There is no workflow-to-receipt mapping, so no coverage percentage can be computed.'),
  },
  {
    id: 'jit-share',
    family: 'Governance',
    name: 'JIT elevation share',
    definition: 'Share of privileged actions performed through an approved just-in-time grant.',
    researchTarget: 'Track (no numeric research target)',
    source: 'jit_list, RBAC require_permission',
    value: () => unmeasured('JIT requests are stored, but privileged-action totals are not instrumented, so the share has no denominator.'),
  },
  {
    id: 'inventory-completeness',
    family: 'Governance',
    name: 'Inventory completeness',
    definition: 'Share of assets with both an SBOM and a Compliance Passport.',
    researchTarget: 'All assets (no numeric research target)',
    source: 'generate_sbom, generate_compliance_passport',
    value: () => unmeasured('No asset inventory rollup joins SBOM and passport documents.'),
  },
  {
    id: 'mttrv',
    family: 'Governance',
    name: 'MTTRv (time to revoke / verify)',
    definition: 'Mean elapsed time from a revoke or verification request to its recorded decision.',
    researchTarget: '<30 min',
    source: 'gateway_revoke_client_key',
    value: () => unmeasured('Decision timestamps are not recorded as a timing series, so a mean cannot be computed.'),
  },
  {
    id: 'evidence-hours',
    family: 'Governance',
    name: 'Evidence hours',
    definition: 'Manual evidence hours avoided after automation, measured against a captured baseline.',
    researchTarget: '200–400 manual → 20–40 automated',
    source: 'evidence templates',
    value: () => unmeasured('Requires a before/after baseline captured in a pilot; no such baseline is stored.'),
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
    definition: 'Busy accelerator time divided by available accelerator time over a window.',
    researchTarget: '≥50%',
    source: 'gpu_pool_stats, get_cluster_metrics',
    value: () => unmeasured('Pool stats record scheduled jobs and seconds, but no busy-time or capacity-time denominator is exposed.'),
  },
  {
    id: 'cache-hit-rate',
    family: 'Cost / ROI',
    name: 'Cache hit rate',
    definition: 'Share of prompt tokens served from the prefix cache.',
    researchTarget: '50–80%',
    source: 'prefix_cache (Rust module)',
    value: () => unmeasured('The prefix-cache module does not expose a hit/miss counter through any command.'),
  },
  {
    id: 'cost-per-outcome',
    family: 'Cost / ROI',
    name: 'Cost per successful outcome',
    definition: 'Attributed spend divided by a defined successful business outcome.',
    researchTarget: 'Trend down (no numeric target)',
    source: 'get_usage_stats, usage_attestation',
    value: () => unmeasured('No outcome definition exists, so there is no denominator for attributed spend.'),
  },
  {
    id: 'payback',
    family: 'Cost / ROI',
    name: 'Payback period',
    definition: 'Implementation and run cost recovered by measured savings.',
    researchTarget: '13–24 months',
    source: 'none',
    value: () => unmeasured('No runtime source. The readiness calculator takes this as user input, not telemetry.'),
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
    definition: '99th percentile time to first token for chat and RAG requests.',
    researchTarget: '300 ms chat / 400 ms RAG',
    source: 'runtime_bench, health panel',
    value: () => unmeasured('No P99 aggregation is exposed by the runtime benchmark or the health panel.'),
  },
  {
    id: 'itl-p99',
    family: 'Operations',
    name: 'ITL P99',
    definition: '99th percentile inter-token latency.',
    researchTarget: 'Track (no numeric research target)',
    source: 'none',
    value: () => unmeasured('No per-token latency stream is exposed.'),
  },
  {
    id: 'error-budget',
    family: 'Operations',
    name: 'Error budget / DORA',
    definition: 'Reliability budget and delivery-performance indicators.',
    researchTarget: 'Track (no numeric research target)',
    source: 'app_logging, get_crash_log',
    value: () => unmeasured('No pipeline joins crash logs and delivery events into a reliability series.'),
  },
  {
    id: 'eval-thresholds',
    family: 'Operations',
    name: 'Eval thresholds',
    definition: 'Pass/fail state of each evaluation suite.',
    researchTarget: 'Pass per suite',
    source: 'evals directory (CI)',
    value: () => unmeasured('Evaluations run in CI and their results are not exposed to the running app.'),
  },
  {
    id: 'exception-rate',
    family: 'Operations',
    name: 'Exception rate',
    definition: 'Share of requests that end in an egress denial or rejected approval.',
    researchTarget: '<5%',
    source: 'egress denials, MCP approvals',
    value: () => unmeasured('No rollup joins denial and approval events to total requests.'),
  },
];
