export function BrandMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="16"
        cy="16"
        r="9.5"
        stroke="#f7a41d"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="48 11.7"
        transform="rotate(-62 16 16)"
      />
      <circle cx="16" cy="16" r="3.4" fill="#f7a41d" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <BrandMark size={26} />
      <span className="display-sm text-[18px] leading-none text-ink">OpenLLM Studio</span>
    </span>
  );
}
