interface BrandMarkProps {
  size?: number;
  /** Slowly sweeps the open gap around the ring — used on loading screens. */
  spinning?: boolean;
  className?: string;
  title?: string;
}

/** OpenLLM Studio mark: an open ring (open weights) around a local core. */
export function BrandMark({ size = 24, spinning = false, className = '', title = 'OpenLLM Studio' }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label={title}
      className={className}
      fill="none"
    >
      <g className={spinning ? 'brand-mark-spin' : undefined} style={{ transformOrigin: '16px 16px' }}>
        <circle
          cx="16"
          cy="16"
          r="11.5"
          stroke="#f7a41d"
          strokeWidth="3.4"
          strokeLinecap="round"
          strokeDasharray="58 14.2"
          transform="rotate(-62 16 16)"
        />
      </g>
      <circle cx="16" cy="16" r="4.2" fill="#f7a41d" />
    </svg>
  );
}
