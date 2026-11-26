/**
 * Dashboard — one screen of recorded activity and local status.
 *
 * Every figure below is read from an existing local command. A command that
 * fails or returns no rows is shown as unavailable or empty; nothing is
 * projected, estimated or invented. The page is strictly read-only: its only
 * side effects are navigation to existing pages and a local refresh.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '../components/settings/SettingsKit';
import {
  KpiRow,
  ShareBar,
  VolumeBar,
  denseTd,
  denseTdRight,
  denseTh,
  denseThRight,
} from '../components/Enterprise/MetricsPrimitives';
import { useAppStore } from '../store/appStore';
import { invoke } from '../lib/tauriInvoke';

export type DashboardDestination = 'chat' | 'library' | 'coding' | 'settings' | 'team' | 'landing';

interface UsageStatsView {
  total_completions: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_duration_ms: number;
  total_cost_cents: number;
}

interface UsageByModelView {
  model_name: string;
  completions: number;
  total_tokens: number;
  total_cost_cents: number;
}

interface RecentTurnView {
  model_name: string;
  completion_tokens: number;
  duration_ms: number | null;
  created_at: string;
}

interface ChainView {
  checked: number;
  valid: boolean;
  signature_valid: boolean;
  root_hash: string;
  failed_indexes: number[];
}

interface HostView {
  running: boolean;
  addr: string | null;
  port: number;
}

interface Snapshot {
  stats: UsageStatsView | null;
  byModel: UsageByModelView[];
  recent: RecentTurnView[];
  chain: ChainView | null;
  host: HostView | null;
}

const EMPTY_SNAPSHOT: Snapshot = { stats: null, byModel: [], recent: [], chain: null, host: null };

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function validStats(value: unknown): value is UsageStatsView {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as UsageStatsView).total_tokens === 'number';
}

function validChain(value: unknown): value is ChainView {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as ChainView).checked === 'number';
}

function validHost(value: unknown): value is HostView {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as HostView).running === 'boolean';
}

function asModels(value: unknown): UsageByModelView[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is UsageByModelView =>
    Boolean(row) && typeof row === 'object' && typeof row.model_name === 'string');
}

function asTurns(value: unknown): RecentTurnView[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is RecentTurnView =>
    Boolean(row) && typeof row === 'object' && typeof row.created_at === 'string');
}

function fmtInt(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

function fmtCompact(value: number): string {
  if (!Number.isFinite(value)) return 'No data';
  if (Math.abs(value) >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (Math.abs(value) >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
  return fmtInt(value);
}

function fmtCost(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** A real hash is shortened for display; an absent hash is never drawn as one. */
function shortHash(hash: string | null | undefined): string {
  if (!hash) return 'Not available';
  return hash.length <= 18 ? hash : `${hash.slice(0, 10)}...${hash.slice(-6)}`;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

interface DayBucket {
  tokens: number;
  turns: number;
  ms: number;
  timedTurns: number;
}

interface RecordedDay extends DayBucket {
  key: string;
}

/** Only recorded turns feed these series. Missing days are never filled in. */
function byRecordedDay(turns: RecentTurnView[]): RecordedDay[] {
  const days = new Map<string, DayBucket>();
  for (const turn of turns) {
    const date = new Date(turn.created_at);
    if (Number.isNaN(date.getTime())) continue;
    const key = dayKey(date);
    const bucket = days.get(key) ?? { tokens: 0, turns: 0, ms: 0, timedTurns: 0 };
    bucket.tokens += num(turn.completion_tokens);
    bucket.turns += 1;
    if (turn.duration_ms && turn.duration_ms > 0) {
      bucket.ms += turn.duration_ms;
      bucket.timedTurns += 1;
    }
    days.set(key, bucket);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, bucket]) => ({ key, ...bucket }));
}

function dayLabel(key: string): string {
  const date = new Date(`${key}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? key
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Latest recorded day against the previous recorded day; no calendar assumption. */
function deltaBetween(current: number | undefined, previous: number | undefined) {
  if (current === undefined || previous === undefined || previous <= 0
    || !Number.isFinite(current) || !Number.isFinite(previous)) return undefined;
  const change = ((current - previous) / previous) * 100;
  if (!Number.isFinite(change) || Math.abs(change) < 0.5) return undefined;
  return {
    text: `${change > 0 ? '+' : ''}${change.toFixed(0)}%`,
    positive: change > 0,
    title: 'Latest recorded day compared with the previous recorded day',
  };
}

interface ModelRow extends UsageByModelView {
  avgMs: number | null;
}

function modelRows(byModel: UsageByModelView[], recent: RecentTurnView[]): ModelRow[] {
  const timing = new Map<string, { ms: number; count: number }>();
  for (const turn of recent) {
    if (!turn.duration_ms || turn.duration_ms <= 0) continue;
    const name = turn.model_name || 'unknown';
    const entry = timing.get(name) ?? { ms: 0, count: 0 };
    entry.ms += turn.duration_ms;
    entry.count += 1;
    timing.set(name, entry);
  }
  return byModel
    .map((model) => {
      const sample = timing.get(model.model_name || 'unknown');
      return { ...model, avgMs: sample && sample.count > 0 ? sample.ms / sample.count : null };
    })
    .sort((a, b) => b.total_tokens - a.total_tokens);
}

export function DashboardPage({ onNavigate }: { onNavigate: (page: DashboardDestination) => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const installedModels = useAppStore((s) => s.installedModels);
  const ollamaConnected = useAppStore((s) => s.ollamaConnected);

  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const [stats, byModel, recent, chain, host] = await Promise.allSettled([
        invoke<unknown>('get_usage_stats', { query: null }),
        invoke<unknown>('get_usage_by_model', {}),
        invoke<unknown>('get_usage_recent', { limit: 200 }),
        invoke<unknown>('verify_audit_chain'),
        invoke<unknown>('get_team_host_status'),
      ]);
      if (cancelled) return;
      setSnapshot({
        stats: stats.status === 'fulfilled' && validStats(stats.value) ? stats.value : null,
        byModel: byModel.status === 'fulfilled' ? asModels(byModel.value) : [],
        recent: recent.status === 'fulfilled' ? asTurns(recent.value) : [],
        chain: chain.status === 'fulfilled' && validChain(chain.value) ? chain.value : null,
        host: host.status === 'fulfilled' && validHost(host.value) ? host.value : null,
      });
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [attempt]);

  const stats = snapshot.stats;
  const rows = modelRows(snapshot.byModel, snapshot.recent);
  const days = byRecordedDay(snapshot.recent);
  const tokenSeries = days.map((day) => day.tokens);
  const turnSeries = days.map((day) => day.turns);
  const speedSeries = days.map((day) => (day.ms > 0 ? day.tokens / (day.ms / 1000) : 0));
  // The recent feed carries completion tokens per turn only. "Total tokens"
  // (prompt + generated) therefore has no prior-period history to compare
  // against; no delta is derived for it. Generated tokens keep their own delta.
  const chartDays = days.slice(-30);
  const peakDay = Math.max(...chartDays.map((day) => day.tokens), 0);
  const chartWidth = 600;
  const chartHeight = 110;
  const chartX = (index: number) => (chartDays.length <= 1
    ? chartWidth / 2
    : (index / (chartDays.length - 1)) * (chartWidth - 4) + 2);
  const chartY = (value: number) => chartHeight - 6 - (peakDay > 0 ? (value / peakDay) * (chartHeight - 18) : 0);
  const avgSpeed = stats && stats.total_duration_ms > 0
    ? stats.total_completion_tokens / (stats.total_duration_ms / 1000)
    : null;
  const showCost = rows.some((row) => row.total_cost_cents > 0);
  const maxTokens = Math.max(...rows.map((row) => row.total_tokens), 1);
  const chainVerified = Boolean(snapshot.chain && snapshot.chain.checked > 0
    && snapshot.chain.valid && snapshot.chain.signature_valid);

  return (
    <main
      aria-labelledby="dashboard-heading"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas"
      data-testid="dashboard-page"
    >
      <header className="flex shrink-0 items-end justify-between gap-4 border-b border-canvas-hairline px-5 py-3">
        <div className="min-w-0">
          <h1 id="dashboard-heading" className="font-display text-[22px] leading-tight text-ink">Dashboard</h1>
          <p className="mt-0.5 text-[12px] leading-snug text-ink-muted">
            Recorded activity and local status on this device.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={refresh}
            loading={loading}
            data-testid="dashboard-refresh"
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onNavigate('chat')}
            data-testid="dashboard-open-chat"
          >
            Open chat
          </Button>
        </div>
      </header>

      {loading && !stats && (
        <p role="status" className="shrink-0 px-5 py-1.5 text-[11px] text-ink-muted">
          Reading local sources…
        </p>
      )}

      <section aria-label="Key metrics" className="shrink-0" data-testid="dashboard-kpis">
        <KpiRow
          columns={5}
          items={[
            {
              label: 'Total tokens',
              value: stats ? fmtCompact(stats.total_tokens) : 'No data',
              numeric: Boolean(stats),
              spark: stats ? tokenSeries : undefined,
              sparkLabel: 'Recorded generated tokens by day',
              note: stats ? 'no prior period' : 'source unavailable',
            },
            {
              label: 'Turns',
              value: stats ? fmtCompact(stats.total_completions) : 'No data',
              numeric: Boolean(stats),
              spark: stats ? turnSeries : undefined,
              sparkLabel: 'Recorded turns by day',
              delta: stats ? deltaBetween(turnSeries[turnSeries.length - 1], turnSeries[turnSeries.length - 2]) : undefined,
              note: stats ? undefined : 'source unavailable',
            },
            {
              label: 'Generated',
              value: stats ? fmtCompact(stats.total_completion_tokens) : 'No data',
              numeric: Boolean(stats),
              spark: stats ? tokenSeries : undefined,
              sparkLabel: 'Recorded generated tokens by day',
              delta: stats ? deltaBetween(tokenSeries[tokenSeries.length - 1], tokenSeries[tokenSeries.length - 2]) : undefined,
              note: stats ? undefined : 'source unavailable',
            },
            {
              label: 'Avg speed',
              value: avgSpeed === null
                ? 'No data'
                : <>{avgSpeed.toFixed(1)} <span className="font-sans text-[11px] text-ink-faint">tok/s</span></>,
              numeric: avgSpeed !== null,
              spark: stats ? speedSeries : undefined,
              sparkLabel: 'Recorded daily throughput',
              delta: stats ? deltaBetween(speedSeries[speedSeries.length - 1], speedSeries[speedSeries.length - 2]) : undefined,
              note: stats ? undefined : 'source unavailable',
            },
            {
              label: 'Recorded cost',
              value: stats ? fmtCost(stats.total_cost_cents) : 'No data',
              numeric: Boolean(stats),
              note: stats ? 'no prior period' : 'source unavailable',
            },
          ]}
        />
      </section>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_330px] items-start gap-3 overflow-hidden p-3">
        <section
          aria-labelledby="dashboard-performance-heading"
          className="flex min-h-0 min-w-0 flex-col self-start overflow-hidden border border-canvas-hairline bg-canvas-raised"
        >
          <header className="flex shrink-0 items-baseline justify-between gap-3 border-b border-canvas-hairline px-3 py-2">
            <div className="min-w-0">
              <h2 id="dashboard-performance-heading" className="text-[13px] font-semibold text-ink">
                Model performance
              </h2>
              <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">
                Recorded turns by model. Share is of total tokens.
              </p>
            </div>
            <span className="shrink-0 text-[11px] tabular-nums text-ink-muted">
              <span className="font-mono">{rows.length}</span> {rows.length === 1 ? 'model' : 'models'}
            </span>
          </header>

          <div className="min-h-0 max-h-[260px] overflow-auto" data-testid="dashboard-model-table">
            {rows.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-8 text-center" data-testid="dashboard-empty-runs">
                <p className="text-[13px] font-medium text-ink-soft">
                  {stats ? 'No recorded runs yet' : 'Usage data unavailable'}
                </p>
                <p className="max-w-[46ch] text-[12px] leading-relaxed text-ink-muted">
                  {stats
                    ? 'Turns appear here after a model answers a request.'
                    : 'The local usage command did not return data. Refresh to try again.'}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate(stats ? 'chat' : 'settings')}
                  data-testid="dashboard-empty-action"
                >
                  {stats ? 'Open chat' : 'Open settings'}
                </Button>
              </div>
            ) : (
              <table className="w-full border-collapse text-left">
                <caption className="sr-only">Recorded performance by model</caption>
                <thead className="sticky top-0 bg-canvas-raised">
                  <tr>
                    <th scope="col" className={denseTh}>Model</th>
                    <th scope="col" className={denseTh}>Share</th>
                    <th scope="col" className={denseThRight}>Tokens</th>
                    <th scope="col" className={denseThRight}>Turns</th>
                    <th scope="col" className={denseThRight}>Avg ms</th>
                    {showCost && <th scope="col" className={denseThRight}>Cost</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.model_name}>
                      <td className={`${denseTd} max-w-[240px] truncate font-mono text-[12px]`} title={row.model_name}>
                        {row.model_name || 'unknown'}
                      </td>
                      <td className={`${denseTd} w-24`}>
                        <span className="block w-20"><ShareBar value={row.total_tokens} max={maxTokens} /></span>
                      </td>
                      <td className={denseTdRight}>{fmtCompact(row.total_tokens)}</td>
                      <td className={denseTdRight}>{fmtInt(row.completions)}</td>
                      <td className={denseTdRight}>
                        {row.avgMs === null
                          ? <span className="font-sans text-ink-faint">No data</span>
                          : fmtInt(row.avgMs)}
                      </td>
                      {showCost && <td className={denseTdRight}>{fmtCost(row.total_cost_cents)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="shrink-0 border-t border-canvas-hairline px-3 py-2">
            <div className="mb-1 flex items-baseline justify-between gap-3">
              <h3 className="text-[12px] font-medium text-ink-muted">Generated tokens by day</h3>
              <span className="text-[11px] tabular-nums text-ink-faint">
                peak <span className="font-mono">{fmtCompact(peakDay)}</span>
              </span>
            </div>
            {chartDays.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-ink-muted">No recorded runs yet</p>
            ) : (
              <>
                <svg
                  viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                  preserveAspectRatio="none"
                  className="h-[104px] w-full text-ink-muted"
                  role="img"
                  aria-label="Generated tokens by recorded day"
                >
                  <line
                    x1={0} x2={chartWidth}
                    y1={chartHeight - 6} y2={chartHeight - 6}
                    className="stroke-canvas-hairline"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                  <polyline
                    points={chartDays.map((day, index) => `${chartX(index).toFixed(1)},${chartY(day.tokens).toFixed(1)}`).join(' ')}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.25}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                  {chartDays.map((day, index) => (
                    <circle
                      key={day.key}
                      cx={chartX(index)}
                      cy={chartY(day.tokens)}
                      r={2.5}
                      fill="currentColor"
                      vectorEffect="non-scaling-stroke"
                    >
                      <title>{`${dayLabel(day.key)}: ${fmtInt(day.tokens)} generated tokens`}</title>
                    </circle>
                  ))}
                </svg>
                <div className="mt-0.5 flex justify-between font-mono text-[11px] tabular-nums text-ink-faint">
                  <span>{dayLabel(chartDays[0].key)}</span>
                  <span>{dayLabel(chartDays[chartDays.length - 1].key)}</span>
                </div>
              </>
            )}
          </div>

          <div className="shrink-0 border-t border-canvas-hairline px-3 py-2">
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <h3 className="text-[12px] font-medium text-ink-muted">Token volume</h3>
              <span className="font-sans text-[11px] text-ink-faint">prompt / generated</span>
            </div>
            {stats ? (
              <VolumeBar
                label="Recorded token volume by type"
                segments={[
                  { label: 'Prompt', value: stats.total_prompt_tokens, display: fmtCompact(stats.total_prompt_tokens) },
                  { label: 'Generated', value: stats.total_completion_tokens, display: fmtCompact(stats.total_completion_tokens) },
                ]}
              />
            ) : (
              <p className="text-[11px] text-ink-muted">No data</p>
            )}
          </div>
        </section>

        <aside aria-label="Status and actions" className="flex min-h-0 flex-col gap-3 overflow-hidden">
          <section
            aria-labelledby="dashboard-status-heading"
            className="shrink-0 border border-canvas-hairline bg-canvas-raised"
            data-testid="dashboard-status"
          >
            <header className="border-b border-canvas-hairline px-3 py-2">
              <h2 id="dashboard-status-heading" className="text-[13px] font-semibold text-ink">Status &amp; evidence</h2>
            </header>
            <dl className="px-3">
              <StatusRow label="Receipt chain">
                {snapshot.chain === null
                  ? 'Unavailable'
                  : snapshot.chain.checked === 0
                    ? 'No receipts recorded'
                    : chainVerified ? 'Verified' : 'Failed'}
                {snapshot.chain && snapshot.chain.checked > 0 && (
                  <span className="text-[11px] tabular-nums text-ink-muted">
                    <span className="font-mono">{fmtInt(snapshot.chain.checked)}</span> checked
                  </span>
                )}
              </StatusRow>
              <StatusRow label="Chain root">
                <span
                  className="font-mono text-[11px] text-ink-soft"
                  title={snapshot.chain?.root_hash || undefined}
                >
                  {shortHash(snapshot.chain?.root_hash)}
                </span>
              </StatusRow>
              <StatusRow
                label="Gateway"
                action={snapshot.host && !snapshot.host.running ? (
                  <RowAction
                    onClick={() => onNavigate('team')}
                    testId="dashboard-gateway-action"
                    label="Open team host settings"
                  >
                    Open team
                  </RowAction>
                ) : undefined}
              >
                {snapshot.host === null
                  ? 'Unavailable'
                  : snapshot.host.running ? 'Running' : 'Gateway not reachable'}
                {snapshot.host?.running && (
                  <span className="font-mono text-[11px] text-ink-muted">
                    {snapshot.host.addr ?? '127.0.0.1'}:{snapshot.host.port}
                  </span>
                )}
              </StatusRow>
              <StatusRow
                label="Models"
                action={installedModels.length === 0 ? (
                  <RowAction
                    onClick={() => onNavigate('library')}
                    testId="dashboard-models-action"
                    label="Open model library"
                  >
                    Open models
                  </RowAction>
                ) : undefined}
              >
                {installedModels.length === 0
                  ? 'No models installed'
                  : <><span className="font-mono tabular-nums">{installedModels.length}</span> installed</>}
              </StatusRow>
              <StatusRow label="Local runtime">
                {ollamaConnected ? 'Reachable' : 'Unreachable'}
              </StatusRow>
            </dl>
            <p className="border-t border-canvas-hairline px-3 py-2 text-[11px] leading-snug text-ink-faint">
              Values are read from local commands. Nothing here is projected.
            </p>
          </section>

          <section
            aria-labelledby="dashboard-recent-heading"
            className="flex min-h-0 max-h-[240px] flex-1 flex-col overflow-hidden border border-canvas-hairline bg-canvas-raised"
            data-testid="dashboard-recent"
          >
            <header className="flex shrink-0 items-baseline justify-between gap-3 border-b border-canvas-hairline px-3 py-2">
              <h2 id="dashboard-recent-heading" className="text-[13px] font-semibold text-ink">Recent runs</h2>
              <span className="text-[11px] tabular-nums text-ink-muted">
                <span className="font-mono">{snapshot.recent.length}</span> in feed
              </span>
            </header>
            <div className="min-h-0 flex-1 overflow-auto">
              {snapshot.recent.length === 0 ? (
                <div className="px-3 py-4 text-center">
                  <p className="text-[12px] text-ink-muted">No recorded runs yet</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-1"
                    onClick={() => onNavigate('chat')}
                    data-testid="dashboard-recent-action"
                  >
                    Open chat
                  </Button>
                </div>
              ) : (
                <ol className="divide-y divide-canvas-hairline">
                  {snapshot.recent.slice(0, 20).map((turn, index) => (
                    <li key={`${turn.created_at}-${index}`} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
                      <span className="min-w-0 truncate font-mono text-[11px] text-ink-soft" title={turn.model_name}>
                        {turn.model_name || 'unknown'}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-muted">
                        {fmtCompact(turn.completion_tokens)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>

          <section
            aria-labelledby="dashboard-actions-heading"
            className="shrink-0 border border-canvas-hairline bg-canvas-raised"
            data-testid="dashboard-actions"
          >
            <header className="border-b border-canvas-hairline px-3 py-2">
              <h2 id="dashboard-actions-heading" className="text-[13px] font-semibold text-ink">Quick actions</h2>
            </header>
            <div className="grid grid-cols-2 gap-px bg-canvas-hairline">
              <ActionButton testId="dashboard-action-library" onClick={() => onNavigate('library')}>Model library</ActionButton>
              <ActionButton testId="dashboard-action-settings" onClick={() => onNavigate('settings')}>Settings &amp; evidence</ActionButton>
              <ActionButton testId="dashboard-action-team" onClick={() => onNavigate('team')}>Team &amp; host</ActionButton>
              <ActionButton testId="dashboard-action-agent" onClick={() => onNavigate('coding')}>Agent workspace</ActionButton>
            </div>
          </section>
        </aside>
      </div>
    </main>
  );
}

function StatusRow({ label, action, children }: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[34px] items-center justify-between gap-3 border-b border-canvas-hairline py-1.5 last:border-b-0">
      <dt className="shrink-0 text-[11px] text-ink-muted">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5 text-[12px] text-ink-soft">
        {children}
        {action}
      </dd>
    </div>
  );
}

function RowAction({ onClick, testId, label, children }: {
  onClick: () => void;
  testId: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      data-testid={testId}
      aria-label={label}
      className="-my-1 h-6 !px-1 !text-[11px]"
    >
      {children}
    </Button>
  );
}

function ActionButton({ onClick, testId, children }: {
  onClick: () => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onClick}
      data-testid={testId}
      className="h-9 w-full justify-center !text-[11.5px]"
    >
      {children}
    </Button>
  );
}
