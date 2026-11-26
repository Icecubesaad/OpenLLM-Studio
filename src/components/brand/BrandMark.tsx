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
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeDasharray="36 16"
        />
      ) : (
        <path
          d="M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Z M7.75 8.75h8.5M7.75 12h8.5M7.75 15.25h5.5"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}
