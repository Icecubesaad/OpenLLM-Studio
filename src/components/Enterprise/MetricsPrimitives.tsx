/**
 * Image-16 metric primitives.
 *
 * Flat charcoal surfaces, 1px hairlines, mono numerals and a monochrome value
 * scale. No shadows, no glow, no gradients, no invented data. The single muted
 * green permitted by the brief is used only for a positive delta badge.
 *
 * All colours come from the existing token palette. The one literal below is
 * that explicitly permitted positive-delta green and is used nowhere else.
 */
import { useState, type ReactNode } from 'react';

/** The only non-neutral colour in the metrics world: positive delta text. */
export const POSITIVE_DELTA = '#7FA98C';

const GREYS = [
  'bg-signal',            // #c6c6c6
  'bg-ink-muted',         // #9e9e9e
  'bg-ink-faint',         // #747474
  'bg-canvas-hairline-strong', // #4d4d4d
  'bg-canvas-elevated',   // #2e2e2e
];

/** Tiny inline trend. Returns plain "No data" when there is no real series. */
export function Sparkline({
  values,
  width = 36,
  height = 12,
  label = 'Trend',
}: {
  values: number[];
  width?: number;
  height?: number;
  label?: string;
}) {
  const clean = values.filter((n) => Number.isFinite(n));
  if (clean.length < 2) {
    // "No data" is copy, not a number: the workhorse sans, never mono.
    return <span className="text-[10px] leading-none text-ink-faint">No data</span>;
  }
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const points = clean
    .map((v, i) => {
      const px = 1 + (i / (clean.length - 1)) * (width - 2);
      const py = height - 2 - ((v - min) / span) * (height - 4);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 text-ink-muted"
      role="img"
      aria-label={label}
    >
      <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} className="stroke-canvas-hairline" strokeWidth={1} />
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/**
 * Small ruled delta chip. The drawn arrow carries the direction, so any sign
 * in the incoming label is stripped — a down arrow plus "-78%" is double-signed.
 */
export function DeltaBadge({
  text,
  positive,
  title,
}: {
  text: string;
  positive: boolean;
  title?: string;
}) {
  const magnitude = text.replace(/^[+-]\s*/, '');
  return (
    <span
      title={title}
      style={positive ? { color: POSITIVE_DELTA } : undefined}
      className={`inline-flex shrink-0 items-center gap-1 border border-canvas-hairline px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${positive ? '' : 'text-ink-muted'}`}
    >
      <svg width="7" height="7" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        {positive ? (
          <path d="M4 6.5V1.5M1.9 3.6 4 1.5l2.1 2.1" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <path d="M4 1.5v5M1.9 4.4 4 6.5l2.1-2.1" strokeLinecap="round" strokeLinejoin="round" />
        )}
      </svg>
      {magnitude}
    </span>
  );
}

export interface KpiItem {
  label: string;
  value: ReactNode;
  hint?: string;
  /** Numbers, hashes and IDs use mono; words stay in the workhorse sans. */
  numeric?: boolean;
  /** Only pass a real series from your own data — never a fabricated shape. */
  spark?: number[];
  /** Honest accessible name when the series is narrower than the KPI label. */
  sparkLabel?: string;
  delta?: { text: string; positive: boolean; title?: string };
  /** Small honest note, e.g. "no prior period" when no earlier data exists. */
  note?: string;
}

const KPI_COLS: Record<2 | 3 | 4 | 5, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-2 sm:grid-cols-3',
  4: 'grid-cols-2 lg:grid-cols-4',
  5: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5',
};

/**
 * Image-16 KPI row: small label, medium tabular number, optional trend/delta.
 * The value sits on its own line and is never truncated. Trends/hints go on a
 * second line so a 36px sparkline can never squeeze a number into "2...".
 */
export function KpiRow({
  items,
  columns = 4,
  className = '',
}: {
  items: KpiItem[];
  columns?: 2 | 3 | 4 | 5;
  className?: string;
}) {
  return (
    <dl className={`grid gap-px border-y border-canvas-hairline bg-canvas-hairline ${KPI_COLS[columns]} ${className}`}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-canvas-raised px-3 py-2">
          <dt className="truncate text-[11px] leading-tight text-ink-muted">{item.label}</dt>
          <dd className="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className={`whitespace-nowrap text-[19px] leading-none text-ink ${item.numeric === false ? 'tabular-nums' : 'font-mono tabular-nums'}`}>
              {item.value}
            </span>
            {item.delta && <DeltaBadge {...item.delta} />}
          </dd>
          {(item.spark || item.hint || item.note) && (
            <dd className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2">
              {item.spark && <Sparkline values={item.spark} label={item.sparkLabel ?? `${item.label} trend`} />}
              {item.hint && <span className="min-w-0 truncate text-[11px] leading-tight text-ink-faint">{item.hint}</span>}
              {item.note && <span className="min-w-0 truncate text-[10px] leading-none text-ink-faint">{item.note}</span>}
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

export interface VolumeSegment {
  label: string;
  value: number;
  /** Preformatted count, e.g. "1,204 tokens". Values are never invented. */
  display?: string;
}

/**
 * Segmented volume bar with a count legend and a hover readout. Monochrome
 * greys only; the bar itself is decorative to screen readers (the legend and
 * readout carry the numbers). Empty data reads "No data".
 */
export function VolumeBar({
  segments,
  label = 'Volume distribution',
}: {
  segments: VolumeSegment[];
  label?: string;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const total = segments.reduce((sum, s) => sum + (Number.isFinite(s.value) ? Math.max(0, s.value) : 0), 0);
  if (total <= 0) return <p className="text-[12px] text-ink-muted">No data</p>;

  const shareOf = (value: number) => (Math.max(0, value) / total) * 100;
  const displayOf = (segment: VolumeSegment) => segment.display ?? Math.round(segment.value).toLocaleString('en-US');
  const active = segments.find((segment) => segment.label === hovered);

  return (
    <div>
      <div className="flex h-2 w-full overflow-hidden bg-canvas-elevated" role="img" aria-label={label}>
        {segments.map((segment, index) => {
          const share = shareOf(segment.value);
          if (share <= 0) return null;
          const readout = `${segment.label}: ${displayOf(segment)} (${share.toFixed(1)}%)`;
          return (
            <div
              key={segment.label}
              className={`${GREYS[index % GREYS.length]} cursor-default border-r border-canvas last:border-r-0 transition-opacity hover:opacity-70 motion-reduce:transition-none`}
              style={{ width: `${share}%` }}
              title={readout}
              onMouseEnter={() => setHovered(segment.label)}
              onMouseLeave={() => setHovered(null)}
            />
          );
        })}
      </div>
      <p role="status" aria-live="polite" className="mt-1.5 min-h-[14px] text-[11px] leading-tight text-ink-muted">
        {active ? `${active.label}: ${displayOf(active)} (${shareOf(active.value).toFixed(1)}%)` : ''}
      </p>
      <ul className="mt-0.5 flex flex-wrap gap-x-4 gap-y-1">
        {segments.map((segment, index) => (
          <li key={segment.label} className="flex items-center gap-1.5 text-[11px] text-ink-muted">
            <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 ${GREYS[index % GREYS.length]}`} />
            <span>{segment.label}</span>
            <span className="font-mono tabular-nums text-ink-soft">{displayOf(segment)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Inline share bar for dense table cells. Purely decorative; numbers stay textual. */
export function ShareBar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <span aria-hidden="true" className="block h-1.5 w-full bg-canvas-elevated">
      <span className="block h-full bg-ink-faint" style={{ width: `${width}%` }} />
    </span>
  );
}

/** Flat single-level panel. Hairline border is the only depth cue. */
export function MetricPanel({
  title,
  note,
  action,
  children,
  heading: Heading = 'h3',
  className = '',
}: {
  title?: string;
  note?: string;
  action?: ReactNode;
  children: ReactNode;
  heading?: 'h2' | 'h3' | 'h4' | 'h5';
  className?: string;
}) {
  return (
    <section className={`border border-canvas-hairline bg-canvas-raised ${className}`}>
      {(title || action) && (
        <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-canvas-hairline px-3 py-2">
          <div className="min-w-0">
            {title && <Heading className="text-[13px] font-semibold leading-tight text-ink">{title}</Heading>}
            {note && <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">{note}</p>}
          </div>
          {action}
        </header>
      )}
      <div className="p-3">{children}</div>
    </section>
  );
}

/** Shared dense table class pair — ruled rows, right-aligned mono numerals. */
export const denseTh = 'whitespace-nowrap border-b border-canvas-hairline px-2.5 py-2 text-left text-[11px] font-medium text-ink-muted';
export const denseThRight = `${denseTh} text-right`;
export const denseTd = 'border-b border-canvas-hairline px-2.5 py-2 align-middle text-[12px] text-ink-soft last:border-b-0';
export const denseTdRight = `${denseTd} text-right font-mono tabular-nums`;
