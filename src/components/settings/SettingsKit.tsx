import type { ReactNode } from 'react';

/** zcode-style setting group: one boxed card, hairline-divided rows. */
export function SettingsGroup({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1f1e1b] divide-y divide-[rgba(250,249,245,0.05)] overflow-hidden">
      {children}
    </div>
  );
}

/**
 * One setting row: title + description on the left, control on the right.
 * `stack` renders the control full-width under the text (long inputs, sliders).
 */
export function SettingsRow({
  title,
  description,
  children,
  stack = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  stack?: boolean;
}) {
  if (stack) {
    return (
      <div className="px-5 py-4">
        <div className="flex items-center justify-between gap-6">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[#e8e4dc]">{title}</div>
            {description && <p className="text-[12px] text-[#6c6a64] mt-0.5 leading-relaxed">{description}</p>}
          </div>
        </div>
        <div className="mt-3">{children}</div>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-4">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-[#e8e4dc]">{title}</div>
        {description && <p className="text-[12px] text-[#6c6a64] mt-0.5 leading-relaxed">{description}</p>}
      </div>
      <div className="shrink-0 flex items-center gap-2">{children}</div>
    </div>
  );
}

/** Mono eyebrow + serif title, with an optional action button on the right. */
export function GroupHeader({
  eyebrow,
  title,
  hint,
  action,
}: {
  eyebrow: string;
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 mb-3">
      <div className="min-w-0">
        <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">{eyebrow}</div>
        <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">{title}</h3>
        {hint && <p className="text-xs text-[#6c6a64] mt-1 leading-relaxed">{hint}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Compact control styles so inputs/selects sit cleanly inside a row. */
export const rowInputClass =
  'h-9 rounded-lg bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] px-3 text-[13px] text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[rgba(250,249,245,0.25)] transition-colors disabled:opacity-50';
export const rowSelectClass = `${rowInputClass} appearance-none cursor-pointer pr-8`;
