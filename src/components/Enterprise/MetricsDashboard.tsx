/**
 * Four-family metrics dashboard. Values come only from local commands that
 * actually return data. Anything without a trustworthy source says so, and
 * research targets are confined to a clearly labelled column.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  gpuPoolStats,
  listGatewayKeys,
  loadClusterMetrics,
  loadGatewayUsage,
  loadHealth,
  loadUsageByMember,
  loadUsageStats,
  verifyChain,
  type ChainVerificationView,
  type ClusterMetricView,
  type GatewayKeyInfoView,
  type GatewayUsageView,
  type HostHealthView,
  type PoolStatsView,
  type UsageByMemberView,
  type UsageStatsView,
} from '../../lib/enterpriseIpc';
import { Button, errorMessage } from '../settings/SettingsKit';
import { LoadingLine, SimpleTable, ViewHeading, type TableColumn } from '../Personas/PersonaBits';
import { KpiRow } from './MetricsPrimitives';
import {
  FAMILIES,
  METRIC_DEFINITIONS,
  type MetricDefinition,
  type MetricValue,
  type SourceKey,
  type Sources,
} from '../Personas/metricsDefinition';
import {
  loadAiMetrics,
  loadGpuPoolNodes,
  loadIntakeRecords,
  loadJitRequests,
  loadNhiAssets,
  loadTeamBillingStats,
  type AiMetricsView,
  type TeamBillingStatsView,
} from '../Personas/metricsModel';
import type { IntakeRecordView, JitRequestView, NhiAssetView, PoolNodeView } from '../../lib/enterpriseIpc';

const SOURCE_KEYS: SourceKey[] = [
  'usageStats', 'usageByMember', 'gpuPoolStats', 'chain',
  'clusterMetrics', 'health', 'gatewayKeys', 'gatewayUsage',
  'aiMetrics', 'billingStats', 'intakeRecords', 'jitRequests', 'nhiAssets', 'gpuPoolNodes',
];

async function loadSources(): Promise<Sources> {
  const results = await Promise.allSettled([
    loadUsageStats(),
    loadUsageByMember(),
    gpuPoolStats(),
    verifyChain(),
    loadClusterMetrics(),
    loadHealth(),
    listGatewayKeys(),
    loadGatewayUsage(),
    loadAiMetrics(),
    loadTeamBillingStats(),
    loadIntakeRecords(),
    loadJitRequests(),
    loadNhiAssets(),
    loadGpuPoolNodes(),
  ]);
  const errors: Partial<Record<SourceKey, string>> = {};
  const valueAt = <T,>(index: number): T | null => {
    const result = results[index];
    if (!result) return null;
    if (result.status === 'rejected') {
      errors[SOURCE_KEYS[index]] = errorMessage(result.reason);
      return null;
    }
    return result.value as T;
  };
  return {
    usageStats: valueAt<UsageStatsView>(0),
    usageByMember: valueAt<UsageByMemberView[]>(1),
    gpuPoolStats: valueAt<PoolStatsView>(2),
    chain: valueAt<ChainVerificationView>(3),
    clusterMetrics: valueAt<ClusterMetricView[]>(4),
    health: valueAt<HostHealthView>(5),
    gatewayKeys: valueAt<GatewayKeyInfoView[]>(6),
    gatewayUsage: valueAt<GatewayUsageView>(7),
    aiMetrics: valueAt<AiMetricsView | null>(8),
    billingStats: valueAt<TeamBillingStatsView | null>(9),
    intakeRecords: valueAt<IntakeRecordView[] | null>(10),
    jitRequests: valueAt<JitRequestView[] | null>(11),
    nhiAssets: valueAt<NhiAssetView[] | null>(12),
    gpuPoolNodes: valueAt<PoolNodeView[] | null>(13),
    errors,
  };
}

function ValueCell({ value }: { value: MetricValue }) {
  if (value.kind === 'measured') {
    return <span className="font-mono text-[13px] tabular-nums text-ink">{value.text}</span>;
  }
  if (value.kind === 'unavailable') {
    return (
      <span className="text-[12px] text-ink-muted">
        Unavailable
        <span className="mt-0.5 block leading-snug text-ink-faint">{value.why}</span>
      </span>
    );
  }
  return (
    <span className="text-[12px] text-ink-soft">
      Not measured yet
      <span className="mt-0.5 block leading-snug text-ink-muted">{value.why}</span>
    </span>
  );
}

function columnsFor(sources: Sources): TableColumn<MetricDefinition>[] {
  return [
    {
      key: 'metric',
      header: 'Metric',
      render: (metric) => (
        <div className="min-w-[180px] max-w-[280px]">
          <p className="text-[13px] font-medium text-ink">{metric.name}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">{metric.definition}</p>
        </div>
      ),
    },
    { key: 'value', header: 'Your value', render: (metric) => <ValueCell value={metric.value(sources)} /> },
    {
      key: 'target',
      header: '2026 research target — not your value',
      render: (metric) => metric.researchTarget
        ? <span className="text-[12px] text-ink-muted">{metric.researchTarget}</span>
        : <span className="text-[12px] text-ink-muted">None</span>,
    },
    {
      key: 'source',
      header: 'Source',
      render: (metric) => <span className="font-mono text-[11.5px] text-ink-muted">{metric.source}</span>,
    },
  ];
}

export function MetricsDashboard() {
  const [sources, setSources] = useState<Sources | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadSources()
      .then((result) => { if (!cancelled) setSources(result); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [nonce]);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  const valueRows = sources
    ? METRIC_DEFINITIONS.map((metric) => ({ id: metric.id, value: metric.value(sources) }))
    : [];
  const measuredCount = valueRows.filter((row) => row.value.kind === 'measured').length;
  const unmeasuredCount = valueRows.filter((row) => row.value.kind === 'unmeasured').length;
  const unavailableCount = valueRows.filter((row) => row.value.kind === 'unavailable').length;
  const sourceErrors = sources ? Object.keys(sources.errors ?? {}).length : 0;

  return (
    <section aria-labelledby="metrics-title">
      <ViewHeading
        id="metrics-title"
        title="Organisation metrics"
        description="Four families of measurement. Every value below is read from a local command; metrics with no trustworthy source are labelled instead of estimated."
        action={<Button size="sm" onClick={refresh} loading={loading} className="min-h-11">Refresh</Button>}
      />

      {loading && <LoadingLine label="Reading local metrics sources" />}

      {!loading && sources && (
        <>
          <KpiRow
            columns={4}
            className="mb-5"
            items={[
              { label: 'Measured', value: measuredCount, hint: `of ${METRIC_DEFINITIONS.length} definitions`, note: 'no prior period' },
              { label: 'Not measured', value: unmeasuredCount, hint: 'no local command produces these', note: 'no prior period' },
              { label: 'Unavailable', value: unavailableCount, hint: 'sources returned an error', note: 'no prior period' },
              { label: 'Source errors', value: sourceErrors, hint: `${SOURCE_KEYS.length} sources read`, note: 'no prior period' },
            ]}
          />

          <p role="note" className="mb-5 border-y border-canvas-hairline bg-canvas-raised px-3 py-2 text-[12px] leading-snug text-ink-muted">
            The target column contains published 2026 research targets. It is not a measurement of this installation.
            “Not measured yet” means no local command produces the value. It is never shown as zero.
          </p>

          <div className="grid gap-4 xl:grid-cols-2">
            {FAMILIES.map((family) => {
              const rows = METRIC_DEFINITIONS.filter((metric) => metric.family === family);
              return (
                <section key={family} className="min-w-0 border border-canvas-hairline bg-canvas">
                  <header className="flex items-baseline justify-between gap-3 border-b border-canvas-hairline px-3 py-2">
                    <h3 className="text-[13px] font-semibold text-ink">{family}</h3>
                    <span className="font-mono text-[11px] tabular-nums text-ink-muted">{rows.length} metrics</span>
                  </header>
                  <div className="max-h-[320px] overflow-auto [&_td]:py-2 [&_th]:py-2 [&_td]:text-[12px]">
                    <SimpleTable
                      caption={`${family} metrics with definitions, measured values and research targets`}
                      columns={columnsFor(sources)}
                      rows={rows}
                      rowKey={(metric) => metric.id}
                    />
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
