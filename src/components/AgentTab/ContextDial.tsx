interface ContextDialProps {
  used: number;
  budget: number;
  size?: number;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

/**
 * Circular context-usage dial. Fills clockwise from the top; turns amber at
 * >=70% and red at >=85% so the user sees compaction pressure before it hits.
 *
 * The value is an estimate (message chars ≈ tokens + injected-context floor),
 * not a model-reported count — except right after /compact, when the parent
 * passes the model-facing size. Labelled as such so it never reads as exact.
 */
export function ContextDial({ used, budget, size = 34 }: ContextDialProps) {
  const safeBudget = budget > 0 ? budget : 1;
  const pct = Math.min(100, Math.max(0, (used / safeBudget) * 100));
  const danger = pct >= 85;
  const warn = pct >= 70 && !danger;
  const color = danger ? '#888888' : warn ? '#aaaaaa' : '#898989';

  const stroke = Math.max(2, Math.round(size / 12));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - pct / 100);

  return (
    <div
      className="relative flex-shrink-0"
      style={{ width: size, height: size }}
      title={`Context (estimate): ≈${used.toLocaleString()} / ${budget.toLocaleString()} tokens · ${Math.round(pct)}%`}
    >
      <svg
        width={size}
        height={size}
        className="-rotate-90"
        role="img"
        aria-label={`Context usage: ${Math.round(pct)} percent`}
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="canvas-hairline"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 500ms ease, stroke 300ms ease' }}
        />
      </svg>
      <span
        aria-hidden="true"
        className="absolute inset-0 flex items-center justify-center font-mono tabular-nums"
        style={{ fontSize: Math.max(8, Math.round(size / 4.2)), color }}
      >
        {Math.round(pct)}%
      </span>
    </div>
  );
}

export { formatTokens };
