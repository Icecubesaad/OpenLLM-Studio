/** The ledger seal, drawn from the current ink so it needs no coloured asset. */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role="img"
      aria-label="OpenLLM Studio"
      className={className}
      style={{ width: size, height: size }}
    >
      <title>OpenLLM Studio</title>
      <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5.25" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7.25 8.5h9.5M7.25 12h9.5M7.25 15.5h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="brand__inner">
      <BrandMark size={30} />
      <span className="brand__name">OpenLLM Studio</span>
    </span>
  );
}
