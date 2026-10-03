import type { AnchorHTMLAttributes, ReactNode } from "react";
import { MetalFx, isMetalFxSupported } from "metal-fx";
import { useEffect, useState } from "react";
import { useReducedMotion } from "../lib/hooks";

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

type Variant = "primary" | "secondary" | "quiet";
type Size = "md" | "lg";

const base =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium transition-colors";
const variants: Record<Variant, string> = {
  primary: "bg-coral text-coral-ink hover:bg-coral-strong",
  secondary: "border border-canvas-hairline-strong text-ink-soft hover:bg-canvas-elevated hover:text-ink",
  quiet: "text-ink-soft hover:text-coral-soft",
};
const sizes: Record<Size, string> = {
  md: "h-10 px-4 text-[14px]",
  lg: "h-12 px-6 text-[15px]",
};

interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: Variant;
  size?: Size;
  external?: boolean;
  children: ReactNode;
}

export function ButtonLink({ variant = "primary", size = "md", external, className, children, ...rest }: ButtonLinkProps) {
  return (
    <a
      className={cx(base, variants[variant], variant !== "quiet" && sizes[size], className)}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      {...rest}
    >
      {children}
    </a>
  );
}

/** Inline text link. */
export function TextLink({ className, external, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { external?: boolean }) {
  return (
    <a
      className={cx("text-coral underline decoration-coral/40 underline-offset-4 hover:decoration-coral", className)}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      {...rest}
    >
      {children}
    </a>
  );
}

/**
 * The one liquid-metal element per page: a CTA that sells something.
 * Falls back to the plain sodium button without WebGL2.
 */
export function MetalCta({ href, external, children }: { href: string; external?: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  const [supported, setSupported] = useState(false);
  useEffect(() => setSupported(isMetalFxSupported()), []);

  if (!supported) {
    return (
      <ButtonLink href={href} external={external} size="lg">
        {children}
      </ButtonLink>
    );
  }
  return (
    <MetalFx preset="gold" theme="dark" strength={0.9} paused={reduced} disableGlow={reduced} style={{ background: "#151e27" }}>
      <a
        href={href}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        className="inline-flex h-12 items-center justify-center whitespace-nowrap px-7 text-[15px] font-medium text-ink"
        style={{ borderRadius: 9999 }}
      >
        {children}
      </a>
    </MetalFx>
  );
}

export function Check({ label = "Included" }: { label?: string }) {
  return (
    <>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="inline-block text-ink-soft">
        <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="sr-only">{label}</span>
    </>
  );
}

export function Section({
  id,
  className,
  children,
  tone = "base",
}: {
  id?: string;
  className?: string;
  children: ReactNode;
  tone?: "base" | "inset";
}) {
  return (
    <section
      id={id}
      className={cx(
        "border-t border-canvas-hairline",
        tone === "inset" && "bg-canvas-inset",
        className,
      )}
    >
      <div className="mx-auto w-full max-w-page px-5 py-20 sm:px-8 lg:py-28">{children}</div>
    </section>
  );
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx("display text-[clamp(30px,4vw,46px)] leading-[1.04] text-ink", className)}>{children}</h2>;
}
