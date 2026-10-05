import type { AnchorHTMLAttributes, ReactNode } from "react";
import { MetalFx, isMetalFxSupported } from "metal-fx";
import { useEffect, useState } from "react";
import { useReducedMotion } from "../lib/hooks";
import { cx } from "../lib/cx";
import { IconTile, type IconName } from "./icons";

export { cx };

type Variant = "primary" | "secondary" | "quiet";
type Size = "sm" | "md" | "lg";

const variants: Record<Variant, string> = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  quiet: "inline-flex items-center gap-2 rounded-full px-3 py-2 font-medium text-ink-soft transition-colors hover:text-coral-soft",
};
const sizes: Record<Size, string> = {
  sm: "h-10 px-5 text-[14px]",
  md: "h-11 px-6 text-[14.5px]",
  lg: "h-[52px] px-8 text-[15.5px]",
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
      className={cx(variants[variant], variant !== "quiet" && sizes[size], className)}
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
      className={cx("font-medium text-coral-soft underline decoration-coral/40 underline-offset-4 transition-colors hover:text-[#e9a58b] hover:decoration-coral", className)}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      {...rest}
    >
      {children}
    </a>
  );
}

/**
 * The one liquid-metal element per page: a CTA that sells something.
 * The gold preset is the closest to the coral palette; without WebGL2 it falls back to the plain coral button.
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
    <MetalFx
      preset="gold"
      theme="dark"
      strength={0.75}
      paused={reduced}
      disableGlow={reduced}
      style={{ background: "linear-gradient(180deg, #cc6c49 0%, #c15f3c 55%, #b05535 100%)" }}
    >
      <a
        href={href}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        className={cx("inline-flex items-center justify-center gap-2 whitespace-nowrap font-semibold text-white", sizes.lg)}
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
      <span className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-coral/15 text-coral-soft ring-1 ring-inset ring-coral/25" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
          <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className="sr-only">{label}</span>
    </>
  );
}

export function Section({
  id,
  className,
  children,
  tone = "base",
  glow,
}: {
  id?: string;
  className?: string;
  children: ReactNode;
  tone?: "base" | "inset";
  /** Soft coral light behind one side of the section. */
  glow?: "left" | "right";
}) {
  if (tone === "inset") {
    return (
      <section id={id} className={cx("px-3 py-6 sm:px-6", className)}>
        <div className="mx-auto max-w-[1320px] rounded-[32px] border border-white/[0.06] bg-[radial-gradient(70%_90%_at_100%_0%,rgba(193,95,60,0.11),transparent_70%),linear-gradient(180deg,rgba(40,37,34,0.6)_0%,rgba(26,26,24,0.4)_100%)] shadow-[inset_0_1px_0_rgba(250,249,245,0.06)] sm:rounded-[44px]">
          <div className="mx-auto w-full max-w-page px-5 py-14 sm:px-8 lg:py-20">{children}</div>
        </div>
      </section>
    );
  }
  return (
    <section id={id} className={cx("relative", className)}>
      {glow && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <div
            className={cx(
              "absolute top-1/2 h-[620px] w-[820px] -translate-y-1/2 bg-[radial-gradient(closest-side,rgba(193,95,60,0.15),transparent)]",
              glow === "right" ? "-right-[260px]" : "-left-[300px]",
            )}
          />
        </div>
      )}
      <div className="relative mx-auto w-full max-w-page px-5 py-14 sm:px-8 lg:py-[88px]">{children}</div>
    </section>
  );
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx("display text-[clamp(32px,4.2vw,50px)] leading-[1.06] text-ink", className)}>{children}</h2>;
}

export function Lead({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("mt-5 max-w-prose text-[17px] leading-[1.7] text-ink-muted", className)}>{children}</p>;
}

/** A feature row: icon tile, title, one paragraph. Rounded and tinted on hover. */
export function FeatureRow({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <li className="row-soft flex gap-4 px-4 py-4 sm:gap-5 sm:px-5 sm:py-[18px]">
      <IconTile name={icon} />
      <div className="min-w-0">
        <h3 className="text-[17px] font-semibold leading-snug text-ink">{title}</h3>
        <p className="mt-1.5 max-w-prose text-[15.5px] leading-[1.65] text-ink-muted">{children}</p>
      </div>
    </li>
  );
}

export function FeatureCard({ icon, title, children, className }: { icon: IconName; title: string; children: ReactNode; className?: string }) {
  return (
    <li className={cx("panel-quiet panel-lift flex gap-4 p-5 sm:p-6", className)}>
      <IconTile name={icon} />
      <div className="min-w-0">
        <h3 className="text-[17px] font-semibold leading-snug text-ink">{title}</h3>
        <p className="mt-1.5 text-[15.5px] leading-[1.65] text-ink-muted">{children}</p>
      </div>
    </li>
  );
}
