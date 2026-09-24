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

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [stats, byModel, recent] = await Promise.all([
          invoke<UsageStats>('get_usage_stats', { query: null }),
          invoke<UsageByModel[]>('get_usage_by_model', {}),
          invoke<UsageRecentRecord[]>('get_usage_recent', { limit: 40 }),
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
  }, [dbPath]);

  if (error) {
    return (
      <div className="p-4 text-[12px] text-[#E07070]">
        Failed to load usage metrics: {error}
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
        <div className="p-4 text-[12px] text-[#E07070]">
          Failed to load usage metrics: unexpected data shape from backend.
        </div>
      );
    }
    return (
      <div className="p-4 text-[12px] text-[#6c6a64]">Loading metrics…</div>
    );
  }

  const tps = tokensPerSecond(stats);
  const avgLatencyMs = stats.total_completions > 0
    ? stats.total_duration_ms / stats.total_completions
    : 0;

  if (variant === 'page') {
    return (
      <div className="space-y-4" data-testid="model-metrics-panel">
        {/* zcode-style stat strip: one card, big numbers, hairline dividers */}
        <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1f1e1b] grid grid-cols-5 divide-x divide-[rgba(250,249,245,0.05)]">
          {([
            ['Total turns', fmtInt(stats.total_completions)],
            ['Total tokens', fmtInt(stats.total_tokens)],
            ['Prompt tokens', fmtInt(stats.total_prompt_tokens)],
            ['Generated', fmtInt(stats.total_completion_tokens)],
            ['Avg speed', `${fmtNum(tps)} tok/s`],
          ] as const).map(([label, value]) => (
            <div key={label} className="px-5 py-4 text-center">
              <div className="text-[20px] font-mono text-[#faf9f5]">{value}</div>
              <div className="text-[11px] text-[#6c6a64] mt-0.5">{label}</div>
            </div>
          ))}
        </div>

        {byModel.length > 0 && (
          <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1f1e1b] divide-y divide-[rgba(250,249,245,0.05)] overflow-hidden">
            {byModel.map((m) => (
              <div key={m.model_name} className="flex items-center justify-between px-5 py-3.5">
                <span className="font-mono text-[12.5px] text-[#e8e4dc] truncate">{m.model_name || 'unknown'}</span>
                <span className="font-mono text-[12px] text-[#a09d96] tabular-nums shrink-0">
                  {fmtInt(m.completions)} turns · {fmtInt(m.total_tokens)} tokens
                </span>
              </div>
            ))}
          </div>
        )}

        {recent.some((r) => r.duration_ms && r.duration_ms > 0) && (
          <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1f1e1b] p-5">
            <div className="text-[12px] text-[#6c6a64] mb-3">Generation speed — last {recent.length} turns (tok/s)</div>
            <ThroughputChart records={recent} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-3 space-y-3" data-testid="model-metrics-panel">

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[#161614] p-3">
          <div className="text-[11px] text-[#6c6a64]">Generation speed</div>
          <div className="text-[18px] font-mono text-[#faf9f5]">{fmtNum(tps)} <span className="text-[11px] text-[#6c6a64]">tok/s</span></div>
        </div>
        <div className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[#161614] p-3">
          <div className="text-[11px] text-[#6c6a64]">Avg turn latency</div>
          <div className="text-[18px] font-mono text-[#faf9f5]">{avgLatencyMs > 0 ? `${fmtNum(avgLatencyMs / 1000, 2)}s` : '—'}</div>
        </div>
        <div className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[#161614] p-3">
          <div className="text-[11px] text-[#6c6a64]">Tokens generated</div>
          <div className="text-[18px] font-mono text-[#faf9f5]">{fmtInt(stats.total_completion_tokens)}</div>
        </div>
        <div className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[#161614] p-3">
          <div className="text-[11px] text-[#6c6a64]">Prompt tokens processed</div>
          <div className="text-[18px] font-mono text-[#faf9f5]">{fmtInt(stats.total_prompt_tokens)}</div>
        </div>
      </div>

      <div className="text-[11px] text-[#6c6a64]">
        {stats.total_completions} turn{stats.total_completions === 1 ? '' : 's'} · {fmtInt(stats.total_tokens)} tokens total
      </div>

      {recent.some((r) => r.duration_ms && r.duration_ms > 0) && (
        <div className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[#161614] p-3">
          <div className="text-[11px] text-[#6c6a64] mb-2">Generation speed — last {recent.length} turns (tok/s)</div>
          <ThroughputChart records={recent} />
        </div>
      )}

      {byModel.length > 0 && (
        <div className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[#161614] overflow-hidden">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-[#6c6a64] text-left">
                <th className="px-3 py-2 font-normal">Model</th>
                <th className="px-3 py-2 font-normal text-right">Turns</th>
                <th className="px-3 py-2 font-normal text-right">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {byModel.map((m) => (
                <tr key={m.model_name} className="border-t border-[rgba(250,249,245,0.05)]">
                  <td className="px-3 py-1.5 font-mono truncate max-w-[220px]">{m.model_name || 'unknown'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(m.completions)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtInt(m.total_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="text-[11px] text-[#6c6a64]">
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
            className="fill-[#C15F3C]"
          >
            <title>{`${b.label}: ${b.tokS.toFixed(1)} tok/s`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
