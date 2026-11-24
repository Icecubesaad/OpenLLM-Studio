interface BrandMarkProps {
  size?: number;
  /** Uses the orbiting mark — for loading screens. */
  spinning?: boolean;
  className?: string;
  title?: string;
}

/**
 * OpenLLM Studio mark. A ledger seal drawn in one stroke of the current ink —
 * no image asset, no colour of its own, so it inherits the surrounding tone.
 */
export function BrandMark({ size = 24, spinning = false, className = '', title = 'OpenLLM Studio' }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role="img"
      aria-label={title}
      className={`shrink-0 ${spinning ? 'motion-safe:animate-spin' : ''} ${className}`}
      style={{ width: size, height: size }}
    >
      <title>{title}</title>
      {spinning ? (
        <circle
          cx="12"
          cy="12"
          r="8.25"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray="36 16"
        />
      ) : (
        <>
          <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5.25" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M7.25 8.5h9.5M7.25 12h9.5M7.25 15.5h6"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}
