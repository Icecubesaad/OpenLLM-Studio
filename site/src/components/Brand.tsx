/** The coral hex mark, same file the app ships (public/logo.png). */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <img
      src="/logo.png"
      alt=""
      width={Math.round((size * 520) / 480)}
      height={size}
      draggable={false}
      className={className}
      style={{ height: size, width: "auto" }}
    />
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-3">
      <BrandMark size={30} />
      <span className="display-sm text-[23px] leading-none text-ink">OpenLLM Studio</span>
    </span>
  );
}
