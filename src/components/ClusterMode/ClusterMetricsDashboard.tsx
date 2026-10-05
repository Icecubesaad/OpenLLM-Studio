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

interface ClusterMetricsDashboardProps {
  data?: ClusterMetrics[];
}

const strokeTokens = '#C15F3C';
const strokeVramTotal = '#a09d96';
const strokeVramFree = '#7ac090';
const strokeQueue = '#d4a843';

function formatTime(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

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
  const hitRate = latest ? Math.round(latest.prefixCacheHitRate * 100) / 100 : 0;

  const emptyState = (
    <div className="flex flex-col items-center justify-center h-48 rounded-lg border border-dashed border-[rgba(250,249,245,0.1)] bg-[#1a1a18]">
      <span className="text-xs text-[#6c6a64]">No metrics available</span>
      {externalData === undefined && (
        <button
          onClick={loadMetrics}
          className="mt-3 px-3 py-1.5 rounded-lg bg-[#252320] border border-[rgba(250,249,245,0.12)] text-[#e8e4dc] text-xs font-medium hover:bg-[#2a2a30] transition-colors"
        >
          Refresh
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-medium text-[#e8e4dc]">Cluster Metrics</h4>
          <p className="text-xs text-[#6c6a64] mt-0.5">Live tokens/sec, VRAM, queue depth, and cache hit rate</p>
        </div>
        <button
          onClick={loadMetrics}
          disabled={isLoading || externalData !== undefined}
          className="px-3 py-1.5 rounded-lg bg-[#252320] border border-[rgba(250,249,245,0.12)] text-[#e8e4dc] text-xs font-medium hover:bg-[#2a2a30] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isLoading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="rounded-[10px] border border-[rgba(224,112,112,0.3)] bg-[rgba(224,112,112,0.06)] px-3 py-2 text-xs text-[#e07070]">
          {error}
        </div>
      )}

      {sortedData.length === 0 && !isLoading ? (
        emptyState
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-[10px] border border-[rgba(250,249,245,0.09)] bg-[#1a1a18] p-4">
            <h5 className="text-xs font-medium text-[#a09d96] mb-3">Tokens / sec</h5>
            <div className="h-48">
              {isLoading && sortedData.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-[#6c6a64]">Loading…</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={sortedData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
                    <CartesianGrid stroke="rgba(250,249,245,0.06)" vertical={false} />
                    <XAxis
                      dataKey="timestamp"
                      tickFormatter={formatTime}
                      stroke="#6c6a64"
                      tick={{ fill: '#6c6a64', fontSize: 10 }}
                      axisLine={{ stroke: 'rgba(250,249,245,0.1)' }}
                      tickLine={false}
                    />
                    <YAxis
                      stroke="#6c6a64"
                      tick={{ fill: '#6c6a64', fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1f1e1b',
                        border: '1px solid rgba(250,249,245,0.1)',
                        borderRadius: '0.5rem',
                      }}
                      labelStyle={{ color: '#a09d96', fontSize: 11 }}
                      itemStyle={{ color: '#e8e4dc', fontSize: 11 }}
                      labelFormatter={(label) => formatTime(label as string)}
                    />
                    <Line
                      type="monotone"
                      dataKey="tokensPerSecond"
                      name="Tokens/sec"
                      stroke={strokeTokens}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="rounded-[10px] border border-[rgba(250,249,245,0.09)] bg-[#1a1a18] p-4">
            <h5 className="text-xs font-medium text-[#a09d96] mb-3">VRAM Usage (GB)</h5>
            <div className="h-48">
              {isLoading && sortedData.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-[#6c6a64]">Loading…</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={sortedData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
                    <defs>
                      <linearGradient id="vramTotal" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={strokeVramTotal} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={strokeVramTotal} stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="vramFree" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={strokeVramFree} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={strokeVramFree} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="rgba(250,249,245,0.06)" vertical={false} />
                    <XAxis
                      dataKey="timestamp"
                      tickFormatter={formatTime}
                      stroke="#6c6a64"
                      tick={{ fill: '#6c6a64', fontSize: 10 }}
                      axisLine={{ stroke: 'rgba(250,249,245,0.1)' }}
                      tickLine={false}
                    />
                    <YAxis
                      stroke="#6c6a64"
                      tick={{ fill: '#6c6a64', fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1f1e1b',
                        border: '1px solid rgba(250,249,245,0.1)',
                        borderRadius: '0.5rem',
                      }}
                      labelStyle={{ color: '#a09d96', fontSize: 11 }}
                      itemStyle={{ color: '#e8e4dc', fontSize: 11 }}
                      labelFormatter={(label) => formatTime(label as string)}
                    />
                    <Legend wrapperStyle={{ fontSize: 10, color: '#a09d96' }} />
                    <Area
                      type="monotone"
                      dataKey="vramTotalGb"
                      name="Total VRAM"
                      stroke={strokeVramTotal}
                      fill="url(#vramTotal)"
                      strokeWidth={2}
                      dot={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="vramFreeGb"
                      name="Free VRAM"
                      stroke={strokeVramFree}
                      fill="url(#vramFree)"
                      strokeWidth={2}
                      dot={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="rounded-[10px] border border-[rgba(250,249,245,0.09)] bg-[#1a1a18] p-4">
            <h5 className="text-xs font-medium text-[#a09d96] mb-3">Queue Depth</h5>
            <div className="h-48">
              {isLoading && sortedData.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-[#6c6a64]">Loading…</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={sortedData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
                    <CartesianGrid stroke="rgba(250,249,245,0.06)" vertical={false} />
                    <XAxis
                      dataKey="timestamp"
                      tickFormatter={formatTime}
                      stroke="#6c6a64"
                      tick={{ fill: '#6c6a64', fontSize: 10 }}
                      axisLine={{ stroke: 'rgba(250,249,245,0.1)' }}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      stroke="#6c6a64"
                      tick={{ fill: '#6c6a64', fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1f1e1b',
                        border: '1px solid rgba(250,249,245,0.1)',
                        borderRadius: '0.5rem',
                      }}
                      labelStyle={{ color: '#a09d96', fontSize: 11 }}
                      itemStyle={{ color: '#e8e4dc', fontSize: 11 }}
                      labelFormatter={(label) => formatTime(label as string)}
                    />
                    <Line
                      type="stepAfter"
                      dataKey="queueDepth"
                      name="Queue depth"
                      stroke={strokeQueue}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="rounded-[10px] border border-[rgba(250,249,245,0.09)] bg-[#1a1a18] p-4 flex flex-col justify-between">
            <div>
              <h5 className="text-xs font-medium text-[#a09d96]">Prefix-Cache Hit Rate</h5>
              <p className="text-[12px] text-[#a09d96] mt-0.5">Latest reported hit rate across cluster</p>
            </div>
            <div className="flex items-baseline gap-1 mt-4">
              <span className="text-[40px] leading-none tabular-nums font-display tracking-display text-[#e8e4dc]">
                {hitRate.toFixed(1)}
              </span>
              <span className="text-sm text-[#a09d96]">%</span>
            </div>
            <div className="mt-4 h-1.5 w-full rounded-full bg-[rgba(250,249,245,0.08)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#C15F3C] transition-all duration-500"
                style={{ width: `${Math.min(100, Math.max(0, hitRate))}%` }}
                role="progressbar"
                aria-valuenow={hitRate}
                aria-valuemin={0}
                aria-valuemax={100}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
