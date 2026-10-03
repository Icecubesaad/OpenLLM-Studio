import type { ReactNode } from 'react';

/** zcode-style setting group: one boxed card, hairline-divided rows. */
export function SettingsGroup({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] divide-y divide-[rgba(214,228,243,0.05)] overflow-hidden">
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
      <div className="px-4 py-3.5">
        <div className="flex items-center justify-between gap-6">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[#d6dfe9]">{title}</div>
            {description && <p className="text-[12px] text-[#627181] mt-0.5 leading-relaxed">{description}</p>}
          </div>
        </div>
        <div className="mt-3">{children}</div>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-6 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-[#d6dfe9]">{title}</div>
        {description && <p className="text-[12px] text-[#627181] mt-0.5 leading-relaxed">{description}</p>}
      </div>
      <div className="shrink-0 flex items-center gap-2">{children}</div>
    </div>
  );
}

/** zcode-style section label: small sans title, optional muted hint, action right. */
export function GroupHeader({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 mb-2">
      <div className="flex items-baseline gap-2 min-w-0">
        <span className="text-[13px] font-medium text-[#d6dfe9]">{title}</span>
        {hint && <span className="text-[12px] text-[#627181] truncate">{hint}</span>}
      </div>
      {action && <div className="shrink-0 flex items-center gap-2">{action}</div>}
    </div>
  );
}

/** Muted footnote row pinned inside a group card. */
export function GroupFootnote({ children }: { children: ReactNode }) {
  return (
    <div className="px-4 py-2.5 text-[11px] text-[#627181] leading-relaxed border-t border-[rgba(214,228,243,0.05)]">
      {children}
    </div>
  );
}

/** Compact control styles so inputs/selects sit cleanly inside a row. */
export const rowInputClass =
  'h-9 rounded-lg bg-[#101820] border border-[rgba(214,228,243,0.07)] px-3 text-[13px] text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[rgba(214,228,243,0.25)] transition-colors disabled:opacity-50';
export const rowSelectClass = `${rowInputClass} appearance-none cursor-pointer pr-8`;
