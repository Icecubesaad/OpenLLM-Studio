interface BrandMarkProps {
  size?: number;
  /** Uses the animated logo — for loading screens. */
  spinning?: boolean;
  className?: string;
  title?: string;
}

/** OpenLLM Studio logo. Static PNG normally, the animated logo while loading. */
export function BrandMark({ size = 24, spinning = false, className = '', title = 'OpenLLM Studio' }: BrandMarkProps) {
  return (
    <img
      src={spinning ? '/animation-logo.gif' : '/logo.png'}
      alt={title}
      width={size}
      height={size}
      draggable={false}
      className={`object-contain select-none ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
