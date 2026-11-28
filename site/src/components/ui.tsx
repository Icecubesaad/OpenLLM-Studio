import type { AnchorHTMLAttributes, ReactNode } from "react";
import { cx } from "../lib/cx";

export { cx };

type Variant = "primary" | "secondary" | "quiet";
type Size = "sm" | "md" | "lg";

const variants: Record<Variant, string> = {
  primary: "btn btn--primary",
  secondary: "btn btn--secondary",
  quiet: "btn btn--quiet",
};
const sizes: Record<Size, string> = {
  sm: "btn--sm",
  md: "btn--md",
  lg: "btn--lg",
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
      className={cx(variants[variant], sizes[size], className)}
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
      className={cx("link", className)}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      {...rest}
    >
      {children}
    </a>
  );
}

/** Kept for import compatibility: the metal effect is deliberately not used on this surface. */
export function MetalCta(props: { href: string; external?: boolean; children: ReactNode }) {
  return <ButtonLink href={props.href} external={props.external} size="lg">{props.children}</ButtonLink>;
}

export function Check({ label = "Included" }: { label?: string }) {
  return (
    <>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="sr-only">{label}</span>
    </>
  );
}

export function Section({
  id,
  className,
  children,
}: {
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={cx("section", className)}>
      <div className="wrap">{children}</div>
    </section>
  );
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx("display section__title", className)}>{children}</h2>;
}

export function Lead({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("section__intro", className)}>{children}</p>;
}
