import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ClusterMetrics } from '../../lib/types';
import { getClusterMetrics } from '../../lib/tauri';
import { KpiRow, MetricPanel, VolumeBar } from '../Enterprise/MetricsPrimitives';

interface ClusterMetricsDashboardProps {
  data?: ClusterMetrics[];
}

// Every chart colour is a token reference. No literal or saturated value.
const GRID = 'var(--hairline)';
const AXIS = 'var(--ink-faint)';
const SURFACE = 'var(--canvas-raised)';
const BORDER = 'var(--hairline)';
const INK = 'var(--ink)';
const MUTED = 'var(--ink-muted)';
const SIGNAL = 'var(--signal)';
const ELEVATED = 'var(--canvas-elevated)';
const LEAF = 'var(--canvas-surface)';

const tooltipStyle = {
  backgroundColor: SURFACE,
  border: `1px solid ${BORDER}`,
  borderRadius: 0,
  boxShadow: 'none',
  padding: '6px 8px',
  fontSize: 11,
  color: INK,
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function vramUsed(point: ClusterMetrics): number {
  return Math.max(0, point.vramTotalGb - point.vramFreeGb);
}

function deltaBadge(current: number, previous: number | undefined, goodWhenUp = true) {
  if (previous === undefined || previous === 0 || !Number.isFinite(previous) || !Number.isFinite(current)) return undefined;
  const change = ((current - previous) / Math.abs(previous)) * 100;
  return {
    text: `${change >= 0 ? '+' : ''}${change.toFixed(0)}%`,
    positive: goodWhenUp ? change >= 0 : change <= 0,
    title: 'Change since previous sample',
  };
}

const axisX = (dataKey = 'timestamp') => ({
  dataKey,
  tickFormatter: formatTime,
  stroke: AXIS,
  tick: { fill: AXIS, fontSize: 10 },
  axisLine: { stroke: GRID },
  tickLine: false,
});

const axisY = (allowDecimals = true) => ({
  stroke: AXIS,
  tick: { fill: AXIS, fontSize: 10 },
  axisLine: false,
  tickLine: false,
  allowDecimals,
  width: 36,
});

export function ClusterMetricsDashboard({ data: externalData }: ClusterMetricsDashboardProps) {
  const [internalData, setInternalData] = useState<ClusterMetrics[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = useMemo(() => externalData ?? internalData ?? [], [externalData, internalData]);
  const sortedData = useMemo(
    () => [...data].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()),
    [data]
  );

  const loadMetrics = useCallback(async () => {
    if (externalData !== undefined) {
      setError(null);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const metrics = (await getClusterMetrics()) ?? [];
      setInternalData(metrics);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load cluster metrics';
      setError(message);
      console.error('Failed to load cluster metrics:', err);
    } finally {
      setIsLoading(false);
    }
  }, [externalData]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  const latest = sortedData[sortedData.length - 1];
  const previous = sortedData[sortedData.length - 2];
  const hitRate = latest ? Math.round(latest.prefixCacheHitRate * 100) / 100 : 0;
  const used = latest ? vramUsed(latest) : 0;
  const free = latest ? Math.max(0, latest.vramFreeGb) : 0;
  const latestTps = latest ? latest.tokensPerSecond : 0;
  const latestQueue = latest ? latest.queueDepth : 0;
  const previousHit = previous ? Math.round(previous.prefixCacheHitRate * 100) / 100 : undefined;
  const tpsDelta = deltaBadge(latestTps, previous?.tokensPerSecond);
  const vramDelta = deltaBadge(used, previous ? vramUsed(previous) : undefined);
  const queueDelta = deltaBadge(latestQueue, previous?.queueDepth, false);
  const hitDelta = deltaBadge(hitRate, previousHit);

  const emptyState = (
    <div className="border border-canvas-hairline bg-canvas-raised px-4 py-8 text-center">
      <p className="text-[12px] text-ink-muted">No metrics available</p>
      {externalData === undefined && (
        <button
          onClick={loadMetrics}
          className="mt-3 border border-canvas-hairline px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:bg-canvas-elevated motion-reduce:transition-none"
        >
          Refresh
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 border-b border-canvas-hairline pb-3">
        <div>
          <h4 className="text-[14px] font-semibold text-ink">Cluster Metrics</h4>
          <p className="mt-0.5 text-[11px] text-ink-muted">Live tokens/sec, VRAM, queue depth and cache hit rate</p>
        </div>
        <button
          onClick={loadMetrics}
          disabled={isLoading || externalData !== undefined}
          className="border border-canvas-hairline px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:bg-canvas-elevated disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
        >
          {isLoading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div role="alert" className="border-y border-canvas-hairline bg-canvas-raised px-3 py-2 text-[12px] text-ink-soft">
          {error}
        </div>
      )}

      {sortedData.length === 0 && !isLoading ? emptyState : (
        <>
          <KpiRow
            columns={4}
            items={[
              {
                label: 'Tokens / sec',
                value: Math.round(latestTps).toLocaleString(),
                spark: sortedData.map((point) => point.tokensPerSecond),
                delta: tpsDelta,
                note: tpsDelta ? undefined : 'no prior period',
              },
              {
                label: 'VRAM used',
                value: `${used} GB`,
                hint: latest ? `of ${latest.vramTotalGb} GB total` : undefined,
                spark: sortedData.map(vramUsed),
                delta: vramDelta,
                note: vramDelta ? undefined : 'no prior period',
              },
              {
                label: 'Queue depth',
                value: latestQueue,
                spark: sortedData.map((point) => point.queueDepth),
                delta: queueDelta,
                note: queueDelta ? undefined : 'no prior period',
              },
              {
                label: 'Prefix-cache hit',
                value: `${hitRate.toFixed(1)}%`,
                spark: sortedData.map((point) => Math.round(point.prefixCacheHitRate * 100) / 100),
                delta: hitDelta,
                note: hitDelta ? undefined : 'no prior period',
              },
            ]}
          />

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <MetricPanel title="Tokens / sec" heading="h5">
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={sortedData} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis {...axisX()} />
                    <YAxis {...axisY()} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelStyle={{ color: MUTED, fontSize: 11 }}
                      itemStyle={{ color: INK, fontSize: 11 }}
                      labelFormatter={(label) => formatTime(label as string)}
                    />
                    <Line
                      type="monotone"
                      dataKey="tokensPerSecond"
                      name="Tokens/sec"
                      stroke={AXIS}
                      strokeWidth={1.5}
                      dot={false}
                      activeDot={{ r: 3, fill: SIGNAL, stroke: SURFACE }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </MetricPanel>

            <MetricPanel title="VRAM usage (GB)" heading="h5">
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={sortedData} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis {...axisX()} />
                    <YAxis {...axisY()} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelStyle={{ color: MUTED, fontSize: 11 }}
                      itemStyle={{ color: INK, fontSize: 11 }}
                      labelFormatter={(label) => formatTime(label as string)}
                    />
                    <Legend wrapperStyle={{ fontSize: 10, color: MUTED }} iconType="plainline" />
                    <Area
                      type="monotone"
                      dataKey="vramTotalGb"
                      name="Total VRAM"
                      stroke={SIGNAL}
                      fill={LEAF}
                      fillOpacity={0.7}
                      strokeWidth={1.5}
                      dot={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="vramFreeGb"
                      name="Free VRAM"
                      stroke={AXIS}
                      fill={ELEVATED}
                      fillOpacity={0.5}
                      strokeWidth={1.5}
                      dot={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </MetricPanel>

            <MetricPanel title="Queue depth" heading="h5">
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={sortedData} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis {...axisX()} />
                    <YAxis {...axisY(false)} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      labelStyle={{ color: MUTED, fontSize: 11 }}
                      itemStyle={{ color: INK, fontSize: 11 }}
                      labelFormatter={(label) => formatTime(label as string)}
                    />
                    <Line
                      type="stepAfter"
                      dataKey="queueDepth"
                      name="Queue depth"
                      stroke={AXIS}
                      strokeWidth={1.5}
                      dot={false}
                      activeDot={{ r: 3, fill: SIGNAL, stroke: SURFACE }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </MetricPanel>

            <MetricPanel title="VRAM allocation" note="Latest sample, split by reported capacity" heading="h5">
              <div className="space-y-4 pt-1">
                <VolumeBar
                  label="VRAM allocation"
                  segments={[
                    { label: 'Used', value: used, display: `${used} GB` },
                    { label: 'Free', value: free, display: `${free} GB` },
                  ]}
                />
                <div className="border-t border-canvas-hairline pt-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[11px] text-ink-muted">Prefix-cache hit rate</span>
                    <span className="font-mono text-[16px] tabular-nums text-ink">{hitRate.toFixed(1)}%</span>
                  </div>
                  <div
                    className="mt-2 h-1.5 w-full bg-canvas-elevated"
                    role="progressbar"
                    aria-valuenow={hitRate}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="h-full bg-ink-faint" style={{ width: `${Math.min(100, Math.max(0, hitRate))}%` }} />
                  </div>
                </div>
              </div>
            </MetricPanel>
          </div>
        </>
      )}
    </div>
  );
}
