import { useEffect, useState } from 'react';
import { invoke } from '../../lib/tauriInvoke';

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

function fmtInt(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function fmtNum(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** Average generation throughput across recorded turns (tok/s). */
function tokensPerSecond(stats: UsageStats): number {
  if (stats.total_duration_ms <= 0) return 0;
  return stats.total_completion_tokens / (stats.total_duration_ms / 1000);
}

export function MetricsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" strokeLinecap="round" />
    </svg>
  );
}

export function ModelMetricsPanel({ dbPath, variant = 'panel' }: { dbPath?: string | null; variant?: 'panel' | 'page' }) {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [byModel, setByModel] = useState<UsageByModel[]>([]);
  const [recent, setRecent] = useState<UsageRecentRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [heatMode, setHeatMode] = useState<'daily' | 'weekly' | 'cumulative'>('daily');
  const [rangeDays, setRangeDays] = useState<7 | 30>(7);
  const [attempt, setAttempt] = useState(0);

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
        setByModel(byModel);
        setRecent(recent);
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
        <p className="text-[#e07070]">Couldn&apos;t load usage metrics.</p>
        <p className="mt-1 break-words text-[#627181]">{error}</p>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setAttempt((n) => n + 1);
          }}
          className="mt-3 rounded-[10px] border border-[rgba(214,228,243,0.12)] px-3 py-1.5 text-[12px] font-medium text-[#d6dfe9] transition-colors hover:bg-[rgba(214,228,243,0.06)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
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
        <div className="p-4 text-[12px] text-[#e07070]">
          Couldn&apos;t read usage metrics: the backend returned data in an unexpected format.
        </div>
      );
    }
    return (
      <div className="p-4 text-[12px] text-[#627181]">Loading metrics…</div>
    );
  }

  const tps = tokensPerSecond(stats);
  const avgLatencyMs = stats.total_completions > 0
    ? stats.total_duration_ms / stats.total_completions
    : 0;

  if (variant === 'page') {
    const hasUsage = stats.total_completions > 0 || recent.length > 0;

    // Tokens per local day from the recent-turn feed.
    const dayKey = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const byDay = new Map<string, { tokens: number; models: Map<string, number> }>();
    for (const r of recent) {
      const d = new Date(r.created_at);
      if (Number.isNaN(d.getTime())) continue;
      const key = dayKey(d);
      const entry = byDay.get(key) ?? { tokens: 0, models: new Map<string, number>() };
      entry.tokens += r.completion_tokens || 0;
      entry.models.set(r.model_name || 'unknown', (entry.models.get(r.model_name || 'unknown') ?? 0) + (r.completion_tokens || 0));
      byDay.set(key, entry);
    }

    const fmtCompact = (n: number) => {
      if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
      if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
      if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
      return fmtInt(n);
    };

    // ── Token-activity heatmap: 12 week-columns × 7 weekday rows ──
    const today = new Date();
    const weeks = 12;
    const gridStart = new Date(today);
    gridStart.setDate(today.getDate() - (weeks * 7 - 1) - today.getDay());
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
    const heatValue = (key: string, tokens: number) => {
      if (heatMode === 'daily') return tokens;
      if (heatMode === 'cumulative') return cum.get(key) ?? 0;
      // weekly keeps day-level cells; intensity normalizes against the busiest
      // single day so quiet weeks read calmer than the daily view.
      return tokens;
    };
    const heatMax = heatMode === 'cumulative' ? Math.max(...cum.values(), 1) : maxDayTokens || 1;
    const heatColor = (tokens: number) => {
      const v = heatValue('', tokens);
      if (v <= 0) return 'rgba(214,228,243,0.05)';
      const t = Math.min(v / heatMax, 1);
      const steps = [0.25, 0.45, 0.65, 0.85, 1];
      const alpha = steps[Math.min(Math.floor(t * steps.length), steps.length - 1)];
      return `rgba(247,164,29,${alpha})`;
    };
    const monthLabels: { left: number; label: string }[] = [];
    for (let w = 0; w < weeks; w++) {
      const d = cells[0][w].date;
      if (d.getDate() <= 7) {
        monthLabels.push({ left: (w / weeks) * 100, label: d.toLocaleString('en-US', { month: 'short' }) });
      }
    }

    // ── Daily token trend for the selected range ──
    const days: { key: string; label: string; total: number; perModel: Map<string, number> }[] = [];
    for (let i = rangeDays - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = dayKey(d);
      days.push({ key, label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), total: 0, perModel: new Map() });
    }
    for (const day of days) {
      const entry = byDay.get(day.key);
      if (!entry) continue;
      day.total = entry.tokens;
      day.perModel = entry.models;
    }
    const modelTotals = new Map<string, number>();
    for (const day of days) day.perModel.forEach((v, m) => modelTotals.set(m, (modelTotals.get(m) ?? 0) + v));
    const topModels = [...modelTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m]) => m);
    const SERIES_COLORS = ['#f7a41d', '#8d9cac'];
    const chartMax = Math.max(...days.map((d) => d.total), 1);
    const W = 600; const H = 150;
    const x = (i: number) => (days.length <= 1 ? W / 2 : (i / (days.length - 1)) * (W - 20) + 10);
    const y = (v: number) => H - 8 - (v / chartMax) * (H - 24);
    const lineFor = (model: string | null) =>
      days.map((d, i) => {
        const v = model === null ? d.total : (d.perModel.get(model) ?? 0);
        return `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      }).join(' ');

    const Segmented = <T extends string | number>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) => (
      <div className="inline-flex items-center bg-[#1c2733] border border-[rgba(214,228,243,0.07)] rounded-lg p-0.5">
        {options.map((opt) => (
          <button
            key={String(opt.value)}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
              opt.value === value ? 'bg-[#eef3f8] text-[#0b1118]' : 'text-[#8d9cac] hover:text-[#d6dfe9]'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    );

    return (
      <div className="space-y-4" data-testid="model-metrics-panel">
        {/* Stat strip */}
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] grid grid-cols-5 divide-x divide-[rgba(214,228,243,0.05)]">
          {([
            ['Total tokens', fmtCompact(stats.total_tokens)],
            ['Total turns', fmtInt(stats.total_completions)],
            ['Prompt tokens', fmtCompact(stats.total_prompt_tokens)],
            ['Generated', fmtCompact(stats.total_completion_tokens)],
            ['Avg speed', `${fmtNum(tps)} tok/s`],
          ] as const).map(([label, value]) => (
            <div key={label} className="px-4 py-4 text-center">
              <div className="text-[20px] font-semibold text-[#eef3f8] tabular-nums">{value}</div>
              <div className="text-[11px] text-[#627181] mt-0.5">{label}</div>
            </div>
          ))}
        </div>

        {/* Token activity */}
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] p-5">
          <div className="flex items-center justify-between mb-4">
            <span className="text-[13px] font-medium text-[#d6dfe9]">Token activity</span>
            <Segmented
              options={[{ value: 'daily' as const, label: 'Daily' }, { value: 'weekly' as const, label: 'Weekly' }, { value: 'cumulative' as const, label: 'Cumulative' }]}
              value={heatMode}
              onChange={setHeatMode}
            />
          </div>
          <div>
            <div className="grid grid-rows-7 gap-[3px]">
              {cells.map((row, dow) => (
                <div key={dow} className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${weeks}, 1fr)` }}>
                  {row.map((cell) => (
                    <span
                      key={cell.key}
                      title={`${cell.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} — ${fmtInt(cell.tokens)} tokens`}
                      className="h-2.5 w-full rounded-[3px]"
                      style={{ backgroundColor: heatColor(cell.tokens) }}
                    />
                  ))}
                </div>
              ))}
            </div>
            <div className="relative h-4 mt-2">
              {monthLabels.map((m, i) => (
                <span
                  key={i}
                  className="absolute text-[10px] text-[#627181]"
                  style={{ left: `${m.left}%` }}
                >
                  {m.label}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Time range */}
        <div className="flex items-center justify-between px-1">
          <span className="text-[13px] font-medium text-[#d6dfe9]">Time range</span>
          <Segmented
            options={[{ value: 7 as const, label: 'Last 7 days' }, { value: 30 as const, label: 'Last 30 days' }]}
            value={rangeDays}
            onChange={setRangeDays}
          />
        </div>

        {/* Daily token trend */}
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] p-5">
          <div className="text-[13px] font-medium text-[#d6dfe9] mb-4">Daily token trend chart</div>
          {hasUsage ? (
            <>
              <div className="flex items-center gap-4 mb-3">
                {topModels.map((m, i) => (
                  <span key={m} className="flex items-center gap-1.5 text-[11px] text-[#8d9cac]">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                    {m}
                  </span>
                ))}
                {topModels.length === 0 && (
                  <span className="flex items-center gap-1.5 text-[11px] text-[#8d9cac]">
                    <span className="w-2 h-2 rounded-full bg-[#4A9EDE]" />
                    all models
                  </span>
                )}
              </div>
              <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[150px]" preserveAspectRatio="none">
                {[0.25, 0.5, 0.75].map((f) => (
                  <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="rgba(214,228,243,0.05)" strokeWidth={1} />
                ))}
                {(topModels.length > 0 ? topModels : [null]).map((m, idx) => (
                  <path
                    key={m ?? 'all'}
                    d={lineFor(m)}
                    fill="none"
                    stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                    strokeWidth={1.5}
                    strokeLinecap="round"
                  />
                ))}
              </svg>
              <div className="flex justify-between text-[10px] text-[#627181] mt-1">
                {days.filter((_, i) => rangeDays === 7 || i % Math.ceil(days.length / 5) === 0 || i === days.length - 1).map((d) => (
                  <span key={d.key}>{d.label}</span>
                ))}
              </div>
            </>
          ) : (
            <div className="py-10 text-center text-[12px] text-[#627181]">
              No usage recorded yet — run the agent and the trend appears here.
            </div>
          )}
        </div>

        {/* Per-model breakdown */}
        {byModel.length > 0 && (
          <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] divide-y divide-[rgba(214,228,243,0.05)] overflow-hidden">
            {byModel.map((m) => (
              <div key={m.model_name} className="flex items-center justify-between px-4 py-3.5">
                <span className="font-mono text-[12.5px] text-[#d6dfe9] truncate">{m.model_name || 'unknown'}</span>
                <span className="font-mono text-[12px] text-[#8d9cac] tabular-nums shrink-0">
                  {fmtInt(m.completions)} turns · {fmtCompact(m.total_tokens)} tokens
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-3 space-y-3" data-testid="model-metrics-panel">

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-[rgba(214,228,243,0.06)] bg-[#101820] p-3">
          <div className="text-[11px] text-[#627181]">Generation speed</div>
          <div className="text-[18px] font-mono text-[#eef3f8]">{fmtNum(tps)} <span className="text-[11px] text-[#627181]">tok/s</span></div>
        </div>
        <div className="rounded-lg border border-[rgba(214,228,243,0.06)] bg-[#101820] p-3">
          <div className="text-[11px] text-[#627181]">Avg turn latency</div>
          <div className="text-[18px] font-mono text-[#eef3f8]">{avgLatencyMs > 0 ? `${fmtNum(avgLatencyMs / 1000, 2)}s` : '—'}</div>
        </div>
        <div className="rounded-lg border border-[rgba(214,228,243,0.06)] bg-[#101820] p-3">
          <div className="text-[11px] text-[#627181]">Tokens generated</div>
          <div className="text-[18px] font-mono text-[#eef3f8]">{fmtInt(stats.total_completion_tokens)}</div>
        </div>
        <div className="rounded-lg border border-[rgba(214,228,243,0.06)] bg-[#101820] p-3">
          <div className="text-[11px] text-[#627181]">Prompt tokens processed</div>
          <div className="text-[18px] font-mono text-[#eef3f8]">{fmtInt(stats.total_prompt_tokens)}</div>
        </div>
      </div>

      <div className="text-[11px] text-[#627181]">
        {stats.total_completions} turn{stats.total_completions === 1 ? '' : 's'} · {fmtInt(stats.total_tokens)} tokens total
      </div>

      {recent.some((r) => r.duration_ms && r.duration_ms > 0) && (
        <div className="rounded-lg border border-[rgba(214,228,243,0.06)] bg-[#101820] p-3">
          <div className="text-[11px] text-[#627181] mb-2">Generation speed — last {recent.length} turns (tok/s)</div>
          <ThroughputChart records={recent} />
        </div>
      )}

      {byModel.length > 0 && (
        <div className="rounded-lg border border-[rgba(214,228,243,0.06)] bg-[#101820] overflow-hidden">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-[#627181] text-left">
                <th className="px-3 py-2 font-normal">Model</th>
                <th className="px-3 py-2 font-normal text-right">Turns</th>
                <th className="px-3 py-2 font-normal text-right">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {byModel.map((m) => (
                <tr key={m.model_name} className="border-t border-[rgba(214,228,243,0.05)]">
                  <td className="px-3 py-1.5 font-mono truncate max-w-[220px]">{m.model_name || 'unknown'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(m.completions)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(m.total_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="text-[11px] text-[#627181]">
        Local-model turns run entirely on your hardware — nothing leaves this machine.
      </div>
    </div>
  );
}

/** Pure-SVG bar chart of per-turn generation speed. No chart dependency —
 *  the bundle stays lean and the graph works offline. */
function ThroughputChart({ records }: { records: UsageRecentRecord[] }) {
  const bars = records
    .map((r) => ({
      tokS: r.duration_ms && r.duration_ms > 0 ? r.completion_tokens / (r.duration_ms / 1000) : 0,
      label: r.model_name,
    }))
    .slice(-40);
  const max = Math.max(...bars.map((b) => b.tokS), 0.0001);
  const W = 100;
  const H = 48;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-16" preserveAspectRatio="none" role="img" aria-label="Tokens per second per turn">
      {bars.map((b, i) => {
        const h = Math.max(1, (b.tokS / max) * (H - 4));
        return (
          <rect
            key={i}
            x={i * (W / bars.length) + 0.5}
            y={H - h}
            width={Math.max(0.8, W / bars.length - 1)}
            height={h}
            rx={0.8}
            className="fill-[#f7a41d]"
          >
            <title>{`${b.label}: ${b.tokS.toFixed(1)} tok/s`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
