import { useEffect, useState, type CSSProperties } from 'react';
import { invoke } from '../../lib/tauriInvoke';
import {
  KpiRow,
  MetricPanel,
  ShareBar,
  VolumeBar,
  denseTh,
  denseThRight,
  denseTd,
  denseTdRight,
} from '../Enterprise/MetricsPrimitives';

interface UsageStats {
  total_completions: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_duration_ms: number;
  total_cost_cents: number;
}

interface UsageByModel {
  model_name: string;
  completions: number;
  total_tokens: number;
  total_cost_cents: number;
}

interface UsageRecentRecord {
  model_name: string;
  completion_tokens: number;
  duration_ms: number | null;
  created_at: string;
}

type DayBucket = { tokens: number; turns: number; models: Map<string, number> };

function fmtInt(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function fmtNum(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return 'No data';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** Image-16 style: 2.4M, 184.0k, 43.0. Never a clipped "2...". */
function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return 'No data';
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return fmtInt(n);
}

/** Round a raw axis step up to a readable 1/2/2.5/5/10 × 10^n tick step. */
function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const multiple of [1, 2, 2.5, 5, 10]) {
    if (multiple * power >= raw) return multiple * power;
  }
  return 10 * power;
}

/** Local models charge nothing. A cost column is only shown when one is recorded. */
function fmtCost(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** The same array/row guards as DashboardPage: malformed IPC never reaches
 *  `byModel.some`, spreads or the daily series builders. */
function asModels(value: unknown): UsageByModel[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is UsageByModel =>
      Boolean(row) && typeof row === 'object' && !Array.isArray(row)
        && typeof (row as UsageByModel).model_name === 'string')
    .map((row) => ({
      model_name: row.model_name,
      completions: num(row.completions),
      total_tokens: num(row.total_tokens),
      total_cost_cents: num(row.total_cost_cents),
    }));
}

function asTurns(value: unknown): UsageRecentRecord[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is UsageRecentRecord =>
      Boolean(row) && typeof row === 'object' && !Array.isArray(row)
        && typeof (row as UsageRecentRecord).created_at === 'string')
    .map((row) => ({
      model_name: typeof row.model_name === 'string' ? row.model_name : '',
      completion_tokens: num(row.completion_tokens),
      duration_ms: typeof row.duration_ms === 'number' && Number.isFinite(row.duration_ms)
        ? row.duration_ms
        : null,
      created_at: row.created_at,
    }));
}

/** Average generation throughput across recorded turns (tok/s). */
function tokensPerSecond(stats: UsageStats): number {
  if (stats.total_duration_ms <= 0) return 0;
  return stats.total_completion_tokens / (stats.total_duration_ms / 1000);
}

/** Bucket the real recent-turn feed by local day. Invalid dates are skipped. */
function buildByDay(recent: UsageRecentRecord[]): Map<string, DayBucket> {
  const byDay = new Map<string, DayBucket>();
  for (const r of recent) {
    const d = new Date(r.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = dayKey(d);
    const entry = byDay.get(key) ?? { tokens: 0, turns: 0, models: new Map<string, number>() };
    entry.tokens += r.completion_tokens || 0;
    entry.turns += 1;
    const model = r.model_name || 'unknown';
    entry.models.set(model, (entry.models.get(model) ?? 0) + (r.completion_tokens || 0));
    byDay.set(key, entry);
  }
  return byDay;
}

/** Clean daily throughput series from recorded turns, not per-turn jitter. */
function dailyTpsSeries(recent: UsageRecentRecord[]): number[] {
  const acc = new Map<string, { tokens: number; ms: number }>();
  for (const r of recent) {
    const d = new Date(r.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = dayKey(d);
    const entry = acc.get(key) ?? { tokens: 0, ms: 0 };
    entry.tokens += r.completion_tokens || 0;
    entry.ms += r.duration_ms && r.duration_ms > 0 ? r.duration_ms : 0;
    acc.set(key, entry);
  }
  return [...acc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entry]) => (entry.ms > 0 ? entry.tokens / (entry.ms / 1000) : 0));
}

/** Per-day mean turn latency from turns that reported a duration. */
function dailyLatencySeries(recent: UsageRecentRecord[]): number[] {
  const acc = new Map<string, { ms: number; turns: number }>();
  for (const r of recent) {
    if (!r.duration_ms || r.duration_ms <= 0) continue;
    const d = new Date(r.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = dayKey(d);
    const entry = acc.get(key) ?? { ms: 0, turns: 0 };
    entry.ms += r.duration_ms;
    entry.turns += 1;
    acc.set(key, entry);
  }
  return [...acc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entry]) => entry.ms / entry.turns);
}

/**
 * Latest recorded sample vs the previous recorded sample. Both values come
 * from the same feed; no calendar day is assumed present and no prior period is
 * invented when only one sample exists.
 */
function deltaFromDays(
  current: number | undefined,
  previous: number | undefined,
  title: string,
  goodWhenUp = true,
) {
  if (current === undefined || previous === undefined || previous <= 0
    || !Number.isFinite(current) || !Number.isFinite(previous)) return undefined;
  const change = ((current - previous) / previous) * 100;
  return {
    text: `${change >= 0 ? '+' : ''}${change.toFixed(0)}%`,
    positive: goodWhenUp ? change >= 0 : change <= 0,
    title,
  };
}

/** Per-model throughput, derived only from turns that reported a duration. */
function perModelTps(recent: UsageRecentRecord[]): Map<string, number> {
  const acc = new Map<string, { tokens: number; ms: number }>();
  for (const r of recent) {
    if (!r.duration_ms || r.duration_ms <= 0) continue;
    const model = r.model_name || 'unknown';
    const entry = acc.get(model) ?? { tokens: 0, ms: 0 };
    entry.tokens += r.completion_tokens || 0;
    entry.ms += r.duration_ms;
    acc.set(model, entry);
  }
  const out = new Map<string, number>();
  for (const [model, entry] of acc) {
    if (entry.ms > 0) out.set(model, entry.tokens / (entry.ms / 1000));
  }
  return out;
}

/** Drawn icon only. The tab label carries the meaning for screen readers. */
export function MetricsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" strokeLinecap="round" />
    </svg>
  );
}

function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
}) {
  return (
    <div className="inline-flex items-center border border-canvas-hairline bg-canvas-raised p-0.5" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={option.value === value}
          className={`px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral motion-reduce:transition-none ${
            // A defined token pair: bg-accent-crail/text-canvas rendered dark-on-dark
            // and made the selected option look disabled.
            option.value === value ? 'bg-canvas-elevated text-ink' : 'text-ink-muted hover:text-ink-soft'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const HEAT_STEPS = [0.25, 0.45, 0.65, 0.85, 1];

const DAY_DELTA_TITLE = 'Latest recorded day compared with the previous recorded day';
const TOKEN_DELTA_TITLE = 'Recorded generated tokens: latest recorded day vs previous recorded day';
const SPEED_DELTA_TITLE = 'Daily throughput: latest recorded day vs previous recorded day';
const LATENCY_DELTA_TITLE = 'Daily turn latency: latest recorded day vs previous recorded day';

export function ModelMetricsPanel({ dbPath, variant = 'panel' }: { dbPath?: string | null; variant?: 'panel' | 'page' }) {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [byModel, setByModel] = useState<UsageByModel[]>([]);
  const [recent, setRecent] = useState<UsageRecentRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [heatMode, setHeatMode] = useState<'daily' | 'weekly' | 'cumulative'>('daily');
  const [rangeDays, setRangeDays] = useState<7 | 30>(7);
  const [attempt, setAttempt] = useState(0);
  const [hoverDay, setHoverDay] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [stats, byModel, recent] = await Promise.all([
          invoke<UsageStats>('get_usage_stats', { query: null }),
          invoke<UsageByModel[]>('get_usage_by_model', {}),
          invoke<UsageRecentRecord[]>('get_usage_recent', { limit: 200 }),
        ]);
        if (cancelled) return;
        setStats(stats);
        setByModel(asModels(byModel));
        setRecent(asTurns(recent));
        setError(null);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dbPath, attempt]);

  if (error) {
    return (
      <div className="p-4 text-[12px]" role="alert">
        <p className="text-ink">Couldn&apos;t load usage metrics.</p>
        <p className="mt-1 break-words text-ink-faint">{error}</p>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setAttempt((n) => n + 1);
          }}
          className="mt-3 rounded-[10px] border border-canvas-hairline-strong px-3 py-1.5 text-[12px] font-medium text-ink-soft transition-colors hover:bg-canvas-hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral motion-reduce:transition-none"
        >
          Try again
        </button>
      </div>
    );
  }

  // A malformed IPC payload (e.g. an array or missing fields) must surface as
  // an error, not crash the whole settings tab inside a formatter.
  const statsValid = !!stats && typeof stats === 'object' && !Array.isArray(stats)
    && typeof stats.total_tokens === 'number';

  if (!statsValid) {
    if (stats) {
      return (
        <div className="p-4 text-[12px] text-ink">
          Couldn&apos;t read usage metrics: the backend returned data in an unexpected format.
        </div>
      );
    }
    return (
      <div className="p-4 text-[12px] text-ink-faint">Loading metrics…</div>
    );
  }

  const tps = tokensPerSecond(stats);
  const avgLatencyMs = stats.total_completions > 0
    ? stats.total_duration_ms / stats.total_completions
    : 0;

  // Only recorded turns feed these series. No shape is synthesised.
  const recentByTime = [...recent].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  const dailyTps = dailyTpsSeries(recentByTime);
  const dailyLatency = dailyLatencySeries(recentByTime);
  const modelSpeed = perModelTps(recentByTime);
  let runningTokens = 0;
  const cumulativeTokens = recentByTime.map((r) => {
    runningTokens += r.completion_tokens || 0;
    return runningTokens;
  });
  const showCost = byModel.some((model) => model.total_cost_cents > 0);
  const maxModelTokens = Math.max(...byModel.map((model) => model.total_tokens), 1);
  const byDay = buildByDay(recentByTime);
  const generatedByDay = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entry]) => entry.tokens);
  const panelSpeedDelta = deltaFromDays(
    dailyTps[dailyTps.length - 1], dailyTps[dailyTps.length - 2], SPEED_DELTA_TITLE,
  );
  const panelLatencyDelta = deltaFromDays(
    dailyLatency[dailyLatency.length - 1], dailyLatency[dailyLatency.length - 2],
    LATENCY_DELTA_TITLE, false,
  );
  const panelGeneratedDelta = deltaFromDays(
    generatedByDay[generatedByDay.length - 1], generatedByDay[generatedByDay.length - 2],
    DAY_DELTA_TITLE,
  );

  /** Shared model-performance table: share bar, tokens, turns, speed, cost. */
  const performanceTable = (minWidth: string) => (
    <div className="max-h-[260px] overflow-auto">
      <table className={`w-full border-collapse text-left ${minWidth}`}>
        <caption className="sr-only">Performance by model</caption>
        <thead>
          <tr>
            <th className={denseTh}>Model</th>
            <th className={denseTh}>Share</th>
            <th className={denseThRight}>Tokens</th>
            <th className={denseThRight}>Turns</th>
            <th className={denseThRight}>Avg tok/s</th>
            {showCost && <th className={denseThRight}>Cost</th>}
          </tr>
        </thead>
        <tbody>
          {[...byModel].sort((a, b) => b.total_tokens - a.total_tokens).map((model) => {
            const name = model.model_name || 'unknown';
            const speed = modelSpeed.get(name);
            return (
              <tr key={name}>
                <td className={`${denseTd} max-w-[220px] truncate font-mono text-[12px]`}>{name}</td>
                <td className={`${denseTd} w-24`}>
                  <span className="block w-20"><ShareBar value={model.total_tokens} max={maxModelTokens} /></span>
                </td>
                <td className={denseTdRight}>{fmtCompact(model.total_tokens)}</td>
                <td className={denseTdRight}>{fmtInt(model.completions)}</td>
                <td className={denseTdRight}>
                  {speed === undefined
                    ? <span className="font-sans text-ink-faint">No data</span>
                    : fmtNum(speed)}
                </td>
                {showCost && (
                  <td className={denseTdRight}>
                    {/* Zero is a recorded local-model price, not a missing value. */}
                    {fmtCost(model.total_cost_cents)}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  if (variant === 'page') {
    // Days are taken from the recorded feed, not from today's calendar. A
    // stale or sparse feed therefore still plots a real, visible series.
    const recordedDays = [...byDay.entries()]
      .map(([key, entry]) => {
        const date = new Date(`${key}T00:00:00`);
        return {
          key,
          date,
          label: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          total: entry.tokens,
          turns: entry.turns,
          perModel: entry.models,
        };
      })
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    const anchor = recordedDays.length > 0 ? recordedDays[recordedDays.length - 1].date : new Date();
    // A real calendar window ending at the newest recorded day, not just the
    // last N records: a sparse feed must not stretch "7 days" over months.
    const windowStart = new Date(anchor);
    windowStart.setDate(anchor.getDate() - (rangeDays - 1));
    const days = recordedDays.filter((day) => day.date >= windowStart);
    const lastDay = days[days.length - 1];
    const prevDay = days[days.length - 2];

    // Every delta below is derived from this feed. Total tokens (prompt +
    // generated) cannot be compared: recent records carry completion tokens
    // only, so that card carries an explicit "no prior period" note. The
    // generated-token delta comes from the same window as the visible chart.
    const turnDelta = deltaFromDays(lastDay?.turns, prevDay?.turns, DAY_DELTA_TITLE);
    const generatedDelta = deltaFromDays(lastDay?.total, prevDay?.total, TOKEN_DELTA_TITLE);
    const speedDelta = deltaFromDays(
      dailyTps[dailyTps.length - 1], dailyTps[dailyTps.length - 2], SPEED_DELTA_TITLE,
    );

    // ── Token-activity heatmap: 12 week-columns × 7 weekday rows, ending at
    //    the latest day that actually has recorded data ──
    const weeks = 12;
    const gridStart = new Date(anchor);
    gridStart.setDate(anchor.getDate() - (weeks * 7 - 1) - anchor.getDay());
    const cells: { key: string; tokens: number; date: Date }[][] = Array.from({ length: 7 }, () => []);
    let maxDayTokens = 0;
    for (let w = 0; w < weeks; w++) {
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(gridStart);
        d.setDate(gridStart.getDate() + w * 7 + dow);
        const key = dayKey(d);
        const tokens = byDay.get(key)?.tokens ?? 0;
        maxDayTokens = Math.max(maxDayTokens, tokens);
        cells[dow].push({ key, tokens, date: d });
      }
    }
    const cum = new Map<string, number>();
    let running = 0;
    for (let w = 0; w < weeks; w++) {
      for (let dow = 0; dow < 7; dow++) {
        const cell = cells[dow][w];
        running += cell.tokens;
        cum.set(cell.key, running);
      }
    }
    const weekTotals = Array.from({ length: weeks }, (_, w) =>
      cells.reduce((sum, row) => sum + row[w].tokens, 0));
    const heatMax = heatMode === 'cumulative'
      ? Math.max(...cum.values(), 1)
      : heatMode === 'weekly'
        ? Math.max(...weekTotals, 1)
        : maxDayTokens || 1;
    const heatValue = (w: number, dow: number) => {
      const cell = cells[dow][w];
      if (heatMode === 'weekly') return weekTotals[w];
      if (heatMode === 'cumulative') return cum.get(cell.key) ?? 0;
      return cell.tokens;
    };
    // Grey scale comes from tokens: one ink colour at stepped opacity over the
    // elevated surface. No literal colour and no saturation.
    const heatStyle = (value: number): CSSProperties => {
      if (value <= 0) return { backgroundColor: 'var(--canvas-elevated)' };
      const t = Math.min(value / heatMax, 1);
      const alpha = HEAT_STEPS[Math.min(Math.floor(t * HEAT_STEPS.length), HEAT_STEPS.length - 1)];
      return { backgroundColor: 'var(--ink-faint)', opacity: alpha };
    };
    const monthLabels: { left: number; label: string }[] = [];
    for (let w = 0; w < weeks; w++) {
      const d = cells[0][w].date;
      if (d.getDate() <= 7) {
        monthLabels.push({ left: (w / weeks) * 100, label: d.toLocaleString('en-US', { month: 'short' }) });
      }
    }

    // ── Daily trend, plotted over the recorded window ──
    const modelTotals = new Map<string, number>();
    for (const day of days) day.perModel.forEach((value, model) => modelTotals.set(model, (modelTotals.get(model) ?? 0) + value));
    const topModels = [...modelTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([model]) => model);
    // Peak stays the recorded maximum; the axis is rounded up to real tick
    // values derived from that peak, so labels and gridlines agree with the plot.
    const peakTokens = Math.max(...days.map((day) => day.total), 0);
    const tickStep = niceStep(peakTokens / 3);
    const chartMax = tickStep > 0 ? Math.ceil(peakTokens / tickStep) * tickStep : 1;
    const ticks = tickStep > 0
      ? Array.from({ length: Math.round(chartMax / tickStep) + 1 }, (_, i) => i * tickStep)
      : [0];
    const W = 600;
    const H = 112;
    const x = (i: number) => (days.length <= 1 ? W / 2 : (i / (days.length - 1)) * (W - 20) + 10);
    const y = (value: number) => H - 8 - (value / chartMax) * (H - 24);
    const lineFor = (model: string | null) =>
      days.map((day, i) => {
        const value = model === null ? day.total : (day.perModel.get(model) ?? 0);
        return `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(value).toFixed(1)}`;
      }).join(' ');

    return (
      <div className="space-y-2" data-testid="model-metrics-panel">
        {/* Top-level date range, above the fold alongside the KPI strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-canvas-hairline pb-2">
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-ink">Usage metrics</h3>
            <p className="mt-0.5 text-[11px] text-ink-muted">Recorded local turns only. Nothing is projected.</p>
          </div>
          <Segmented
            label="Usage chart window"
            options={[{ value: 7 as const, label: 'Last 7 days' }, { value: 30 as const, label: 'Last 30 days' }]}
            value={rangeDays}
            onChange={setRangeDays}
          />
        </div>

        <KpiRow
          columns={5}
          items={[
            {
              label: 'Total tokens',
              value: fmtCompact(stats.total_tokens),
              // The spark is strictly generated tokens; the feed has no prompt
              // history, so this KPI has no comparable prior period.
              sparkLabel: 'Recorded generated tokens by day',
              spark: days.map((day) => day.total),
              note: 'no prior period',
            },
            {
              label: 'Total turns',
              value: fmtCompact(stats.total_completions),
              spark: days.map((day) => day.turns),
              delta: turnDelta,
              note: turnDelta ? undefined : 'no prior period',
            },
            {
              label: 'Prompt tokens',
              value: fmtCompact(stats.total_prompt_tokens),
              // No prompt-token field exists in the recorded feed.
              note: 'no prior period',
            },
            {
              label: 'Generated',
              value: fmtCompact(stats.total_completion_tokens),
              spark: generatedByDay,
              delta: generatedDelta,
              note: generatedDelta ? undefined : 'no prior period',
            },
            {
              label: 'Avg speed',
              value: <>{fmtNum(tps)} <span className="font-sans text-[11px] text-ink-faint">tok/s</span></>,
              // Daily series, not the noisy per-turn jitter.
              spark: dailyTps,
              delta: speedDelta,
              note: speedDelta ? undefined : 'no prior period',
            },
          ]}
        />

        {/* Distribution bars stay above the fold at 1440x900, with their legend
            and per-segment counts always visible (not hover-only). */}
        <div className="grid gap-2 lg:grid-cols-2">
          <MetricPanel title="Traffic distribution" note="Share of tokens by model">
            {byModel.length > 0 ? (
              <VolumeBar
                label="Traffic distribution by model"
                segments={byModel.map((model) => ({
                  label: model.model_name || 'unknown',
                  value: model.total_tokens,
                  display: fmtCompact(model.total_tokens),
                }))}
              />
            ) : <p className="text-[12px] text-ink-muted">No data</p>}
          </MetricPanel>
          <MetricPanel title="Token volume">
            <VolumeBar
              label="Token volume by type"
              segments={[
                { label: 'Prompt', value: stats.total_prompt_tokens, display: fmtCompact(stats.total_prompt_tokens) },
                { label: 'Generated', value: stats.total_completion_tokens, display: fmtCompact(stats.total_completion_tokens) },
              ]}
            />
          </MetricPanel>
        </div>

        {/* Daily token trend, a real plotted series from the recorded feed */}
        <MetricPanel
          title="Daily token trend"
          note={`${rangeDays}-day window selected · ${days.length} recorded day${days.length === 1 ? '' : 's'} shown`}
          action={<span className="text-[11px] tabular-nums text-ink-muted">peak {fmtCompact(peakTokens)} tokens/day</span>}
        >
          {days.length > 0 ? (
            <>
              <div className="mb-1.5 flex flex-wrap items-center gap-4">
                {topModels.length > 0 ? topModels.map((model, i) => (
                  <span key={model} className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                    <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 ${i === 0 ? 'bg-signal' : 'bg-ink-muted'}`} />
                    {model}
                  </span>
                )) : (
                  <span className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                    <span aria-hidden="true" className="inline-block h-1.5 w-1.5 bg-signal" />
                    all models
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                {/* Tick labels are HTML so preserveAspectRatio="none" cannot stretch them. */}
                <div aria-hidden="true" className="relative h-[112px] w-8 shrink-0">
                  {ticks.slice().reverse().map((tick) => (
                    <span
                      key={tick}
                      className="absolute right-0 -translate-y-1/2 font-mono text-[11px] leading-none tabular-nums text-ink-faint"
                      style={{ top: `${(y(tick) / H) * 100}%` }}
                    >
                      {fmtCompact(tick)}
                    </span>
                  ))}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="relative">
                    <svg viewBox={`0 0 ${W} ${H}`} className="h-[112px] w-full" preserveAspectRatio="none" role="img" aria-label="Daily token trend">
                      {ticks.map((tick) => (
                        <line key={tick} aria-hidden="true" x1={0} x2={W} y1={y(tick)} y2={y(tick)} stroke="var(--hairline)" strokeWidth={1} />
                      ))}
                      {(topModels.length > 0 ? topModels : [null]).map((model, idx) => (
                        <path
                          key={model ?? 'all'}
                          d={lineFor(model)}
                          fill="none"
                          stroke={idx === 0 ? 'var(--signal)' : 'var(--ink-faint)'}
                          strokeWidth={1.5}
                          strokeLinecap="round"
                        />
                      ))}
                      {days.map((day, i) => (
                        <rect
                          key={day.key}
                          x={i === 0 ? 0 : x(i) - (x(1) - x(0)) / 2}
                          y={0}
                          width={days.length > 1 ? x(1) - x(0) : W}
                          height={H}
                          fill="transparent"
                          onMouseEnter={() => setHoverDay(i)}
                          onMouseLeave={() => setHoverDay(null)}
                        />
                      ))}
                    </svg>
                    {hoverDay !== null && days[hoverDay] && (
                      <div
                        className="pointer-events-none absolute top-1 z-10 flex gap-2 border border-canvas-hairline bg-canvas px-2 py-1 text-[10px] text-ink-muted"
                        style={{
                          left: `${days.length > 1 ? (hoverDay / (days.length - 1)) * 100 : 50}%`,
                          transform: 'translateX(-50%)',
                        }}
                      >
                        <span>{days[hoverDay].label}</span>
                        <span className="font-mono tabular-nums text-ink">{fmtInt(days[hoverDay].total)}</span>
                        <span>tokens</span>
                      </div>
                    )}
                  </div>
                  <div className="mt-0.5 flex justify-between text-[11px] text-ink-faint">
                    {days.filter((_, i) => rangeDays === 7 || i % Math.ceil(days.length / 5) === 0 || i === days.length - 1).map((day) => (
                      <span key={day.key}>{day.label}</span>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <p className="py-8 text-center text-[12px] text-ink-muted">No data. Run the agent to record token activity.</p>
          )}
        </MetricPanel>

        {/* Token activity heatmap with an explicit grey scale */}
        <MetricPanel
          title="Token activity"
          note={`${weeks} weeks ending on the latest recorded day`}
          action={
            <Segmented
              options={[
                { value: 'daily' as const, label: 'Daily' },
                { value: 'weekly' as const, label: 'Weekly' },
                { value: 'cumulative' as const, label: 'Cumulative' },
              ]}
              value={heatMode}
              onChange={setHeatMode}
            />
          }
        >
          {recordedDays.length > 0 ? (
            <>
              <div className="grid grid-rows-7 gap-[2px]">
                {cells.map((row, dow) => (
                  <div key={dow} className="grid gap-[2px]" style={{ gridTemplateColumns: `repeat(${weeks}, 1fr)` }}>
                    {row.map((cell, w) => (
                      <span
                        key={cell.key}
                        title={`${cell.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${fmtInt(cell.tokens)} tokens`}
                        className="h-2 w-full"
                        style={heatStyle(heatValue(w, dow))}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <div className="relative mt-2 h-4">
                {monthLabels.map((month, i) => (
                  <span key={i} className="absolute text-[11px] text-ink-faint" style={{ left: `${month.left}%` }}>
                    {month.label}
                  </span>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-canvas-hairline pt-2">
                <span className="text-[11px] text-ink-faint">Less</span>
                {HEAT_STEPS.map((alpha) => (
                  <span key={alpha} aria-hidden="true" className="h-2 w-4" style={{ backgroundColor: 'var(--ink-faint)', opacity: alpha }} />
                ))}
                <span className="text-[11px] text-ink-faint">More tokens</span>
              </div>
            </>
          ) : <p className="py-4 text-center text-[12px] text-ink-muted">No data</p>}
        </MetricPanel>

        {/* Model performance */}
        <MetricPanel title="Model performance" note="Share, tokens, turns, speed and cost per model">
          {byModel.length > 0 ? performanceTable('min-w-[560px]') : <p className="text-[12px] text-ink-muted">No data</p>}
        </MetricPanel>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-3 space-y-3" data-testid="model-metrics-panel">
      <KpiRow
        columns={2}
        items={[
          {
            label: 'Generation speed',
            value: <>{fmtNum(tps)} <span className="font-sans text-[11px] text-ink-faint">tok/s</span></>,
            spark: dailyTps,
            delta: panelSpeedDelta,
            note: panelSpeedDelta ? undefined : 'no prior period',
          },
          {
            label: 'Avg turn latency',
            value: avgLatencyMs > 0 ? `${fmtNum(avgLatencyMs / 1000, 2)}s` : 'No data',
            numeric: false,
            spark: dailyLatency,
            delta: panelLatencyDelta,
            note: panelLatencyDelta ? undefined : 'no prior period',
          },
          {
            label: 'Tokens generated',
            value: fmtCompact(stats.total_completion_tokens),
            spark: cumulativeTokens,
            delta: panelGeneratedDelta,
            note: panelGeneratedDelta ? undefined : 'no prior period',
          },
          {
            label: 'Prompt tokens processed',
            value: fmtCompact(stats.total_prompt_tokens),
            note: 'no prior period',
          },
        ]}
      />

      <div className="flex flex-wrap gap-3 text-[11px] text-ink-muted">
        <span>{stats.total_completions} turn{stats.total_completions === 1 ? '' : 's'}</span>
        <span>{fmtCompact(stats.total_tokens)} tokens total</span>
      </div>

      {recent.some((r) => r.duration_ms && r.duration_ms > 0) && (
        <MetricPanel title="Generation speed" note={`Last ${recent.length} turns (tok/s)`}>
          <ThroughputChart records={recent} />
        </MetricPanel>
      )}

      <MetricPanel title="Model performance" note="Share, tokens, turns, speed and cost per model">
        {byModel.length > 0 ? performanceTable('min-w-[440px]') : <p className="text-[12px] text-ink-muted">No data</p>}
      </MetricPanel>

      <p className="text-[11px] leading-relaxed text-ink-faint">
        Local-model turns run entirely on your hardware. Nothing leaves this machine.
      </p>
    </div>
  );
}

/** Pure-SVG bar chart of per-turn generation speed. No chart dependency,
 *  so the graph still works offline. */
function ThroughputChart({ records }: { records: UsageRecentRecord[] }) {
  const bars = records
    .map((r) => ({
      tokS: r.duration_ms && r.duration_ms > 0 ? r.completion_tokens / (r.duration_ms / 1000) : 0,
      label: r.model_name,
    }))
    .slice(-40);
  const max = Math.max(...bars.map((bar) => bar.tokS), 0.0001);
  const W = 100;
  const H = 48;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" preserveAspectRatio="none" role="img" aria-label="Tokens per second per turn">
      <line aria-hidden="true" x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--hairline)" strokeWidth={1} />
      {bars.map((bar, i) => {
        const h = Math.max(1, (bar.tokS / max) * (H - 4));
        return (
          <rect
            key={i}
            x={i * (W / bars.length) + 0.5}
            y={H - h}
            width={Math.max(0.8, W / bars.length - 1)}
            height={h}
            className="fill-ink-faint"
          >
            <title>{`${bar.label}: ${bar.tokS.toFixed(1)} tok/s`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
