import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

/**
 * Settings design kit — one small system for every settings, licence and admin
 * surface. Slate & Sodium: hairline rows over boxed cards, amber only for the
 * primary action / active state / focus, signal-teal only for "healthy".
 * Radii: 6 inputs in rows, 10 controls and panels, 14 modals.
 */

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Turn whatever a Tauri command rejected with into a one-line message. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string') {
    return (e as { message: string }).message;
  }
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

/** True only once `flag` has been on for `ms` — keeps loading effects off short waits. */
export function useDelayedFlag(flag: boolean, ms = 1500): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!flag) {
      setOn(false);
      return;
    }
    const t = setTimeout(() => setOn(true), ms);
    return () => clearTimeout(t);
  }, [flag, ms]);
  return on;
}

// ─── Save feedback ──────────────────────────────────────────────────────────

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/** Wraps an async save so every section gets saving / saved / failed feedback. */
export function useSaveState(resetAfterMs = 3500) {
  const [state, setState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
      if (timer.current) clearTimeout(timer.current);
      setState('saving');
      setError(null);
      try {
        const value = await fn();
        if (mounted.current) {
          setState('saved');
          timer.current = setTimeout(() => mounted.current && setState('idle'), resetAfterMs);
        }
        return { ok: true, value };
      } catch (e) {
        if (mounted.current) {
          setState('error');
          setError(errorMessage(e));
        }
        return { ok: false };
      }
    },
    [resetAfterMs],
  );

  const reset = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setState('idle');
    setError(null);
  }, []);

  return { state, error, run, reset, saving: state === 'saving' };
}

/** Inline save feedback. Announced politely; errors say what to do next. */
export function SaveStatus({
  state,
  error,
  savedText = 'Saved',
  savingText = 'Saving…',
  fix,
}: {
  state: SaveState;
  error?: string | null;
  savedText?: string;
  savingText?: string;
  /** What the user can do about a failure, shown after the error. */
  fix?: string;
}) {
  return (
    <span role="status" aria-live="polite" className="inline-flex min-h-[20px] items-center text-[12px]">
      {state === 'saving' && <span className="text-[#8d9cac]">{savingText}</span>}
      {state === 'saved' && (
        <span className="inline-flex items-center gap-1.5 text-[#5fd3b3]">
          <CheckIcon className="h-3.5 w-3.5" />
          {savedText}
        </span>
      )}
      {state === 'error' && (
        <span className="text-[#e07070]">
          Couldn’t save{error ? `: ${error}` : ''}
          {fix ? ` ${fix}` : ''}
        </span>
      )}
    </span>
  );
}

// ─── Icons (tiny, shared) ───────────────────────────────────────────────────

type IconProps = { className?: string };

export function CheckIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
    </svg>
  );
}

export function Spinner({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg className={cx(className, 'animate-spin motion-reduce:animate-none')} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}

function ChevronIcon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );
}

// ─── Layout ─────────────────────────────────────────────────────────────────

/** Page title — the one place display type is used on a settings screen. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="font-display text-[28px] leading-[1.1] tracking-display text-[#eef3f8]">{title}</h1>
        {description && <p className="mt-2 max-w-[60ch] text-[13px] leading-relaxed text-[#8d9cac]">{description}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </header>
  );
}

/** A titled block of settings. Title is a plain sentence-case label, not an eyebrow. */
export function Section({
  title,
  description,
  action,
  children,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className="mt-10 first:mt-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={headingId} className="text-[14px] font-semibold text-[#eef3f8]">
            {title}
          </h2>
          {description && <p className="mt-1 max-w-[64ch] text-[12px] leading-relaxed text-[#8d9cac]">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** Section header without a body, for sections that render their own rows. */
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
    <div className="mb-3 mt-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 first:mt-0">
      <div className="min-w-0">
        <h2 className="text-[14px] font-semibold text-[#eef3f8]">{title}</h2>
        {hint && <p className="mt-1 max-w-[64ch] text-[12px] leading-relaxed text-[#8d9cac]">{hint}</p>}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

/** Hairline-separated rows — open layout, no card chrome. */
export function SettingsGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('border-y border-[rgba(214,228,243,0.07)]', className)}>{children}</div>;
}

/**
 * One setting: label + helper on the left, control on the right. Wraps under
 * the text on narrow widths. `stack` puts the control on its own full-width line.
 */
export function SettingsRow({
  title,
  description,
  children,
  stack = false,
  labelFor,
  badge,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
  labelFor?: string;
  badge?: ReactNode;
}) {
  const text = (
    <div className="min-w-0 flex-1 basis-[240px]">
      <div className="flex items-center gap-2">
        {labelFor ? (
          <label htmlFor={labelFor} className="text-[13px] font-medium text-[#d6dfe9]">
            {title}
          </label>
        ) : (
          <div className="text-[13px] font-medium text-[#d6dfe9]">{title}</div>
        )}
        {badge}
      </div>
      {description && <p className="mt-0.5 max-w-[60ch] text-[12px] leading-relaxed text-[#8d9cac]">{description}</p>}
    </div>
  );
  if (stack) {
    return (
      <div className="border-t border-[rgba(214,228,243,0.07)] py-4 first:border-t-0">
        {text}
        {children && <div className="mt-3">{children}</div>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[rgba(214,228,243,0.07)] py-4 first:border-t-0">
      {text}
      {children && <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>}
    </div>
  );
}

/** Muted footnote under a group. */
export function GroupFootnote({ children }: { children: ReactNode }) {
  return <p className="mt-2.5 max-w-[64ch] text-[12px] leading-relaxed text-[#627181]">{children}</p>;
}

/** Boxed focal object (plan, danger zone). Use sparingly. */
export function Panel({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'danger' | 'accent';
  className?: string;
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-[rgba(224,112,112,0.28)] bg-[rgba(224,112,112,0.04)]'
      : tone === 'accent'
        ? 'border-[rgba(247,164,29,0.28)] bg-[rgba(247,164,29,0.04)]'
        : 'border-[rgba(214,228,243,0.09)] bg-[#151e27]';
  return <div className={cx('rounded-[10px] border p-4 sm:p-5', toneClass, className)}>{children}</div>;
}

/** Destructive actions live here, apart from everyday controls. */
export function DangerZone({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel tone="danger">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-[240px]">
          <h3 className="text-[13px] font-semibold text-[#eef3f8]">{title}</h3>
          <p className="mt-0.5 max-w-[60ch] text-[12px] leading-relaxed text-[#8d9cac]">{description}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
      </div>
    </Panel>
  );
}

// ─── Notices & status ───────────────────────────────────────────────────────

export type KitTone = 'neutral' | 'ok' | 'accent' | 'warn' | 'danger';

const TONE_TEXT: Record<KitTone, string> = {
  neutral: 'text-[#8d9cac]',
  ok: 'text-[#5fd3b3]',
  accent: 'text-[#f7a41d]',
  warn: 'text-[#e6d25a]',
  danger: 'text-[#e07070]',
};
const TONE_DOT: Record<KitTone, string> = {
  neutral: 'bg-[#627181]',
  ok: 'bg-[#5fd3b3]',
  accent: 'bg-[#f7a41d]',
  warn: 'bg-[#e6d25a]',
  danger: 'bg-[#e07070]',
};
const TONE_PILL: Record<KitTone, string> = {
  neutral: 'bg-[rgba(214,228,243,0.06)] text-[#8d9cac]',
  ok: 'bg-[rgba(95,211,179,0.10)] text-[#5fd3b3]',
  accent: 'bg-[rgba(247,164,29,0.12)] text-[#ffc15e]',
  warn: 'bg-[rgba(230,210,90,0.10)] text-[#e6d25a]',
  danger: 'bg-[rgba(224,112,112,0.10)] text-[#e07070]',
};

export function StatusPill({
  tone = 'neutral',
  children,
  dot = true,
}: {
  tone?: KitTone;
  children: ReactNode;
  dot?: boolean;
}) {
  return (
    <span className={cx('inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[11px] font-medium', TONE_PILL[tone])}>
      {dot && <span className={cx('h-1.5 w-1.5 rounded-full', TONE_DOT[tone])} aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Coloured text status (no pill) for dense rows. */
export function StatusText({ tone = 'neutral', children }: { tone?: KitTone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-[12px] font-medium', TONE_TEXT[tone])}>
      <span className={cx('h-1.5 w-1.5 rounded-full', TONE_DOT[tone])} aria-hidden="true" />
      {children}
    </span>
  );
}

type NoticeTone = 'info' | 'ok' | 'warn' | 'danger';
const NOTICE_TONE: Record<NoticeTone, string> = {
  info: 'border-[rgba(214,228,243,0.12)] bg-[rgba(214,228,243,0.03)]',
  ok: 'border-[rgba(95,211,179,0.28)] bg-[rgba(95,211,179,0.05)]',
  warn: 'border-[rgba(230,210,90,0.28)] bg-[rgba(230,210,90,0.05)]',
  danger: 'border-[rgba(224,112,112,0.30)] bg-[rgba(224,112,112,0.06)]',
};
const NOTICE_ICON: Record<NoticeTone, string> = {
  info: 'text-[#8d9cac]',
  ok: 'text-[#5fd3b3]',
  warn: 'text-[#e6d25a]',
  danger: 'text-[#e07070]',
};
const NOTICE_PATH: Record<NoticeTone, string> = {
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  ok: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  warn: 'M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z',
  danger: 'M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
};

/** Inline message: what happened, and what to do about it. */
export function Notice({
  tone = 'info',
  title,
  children,
  action,
}: {
  tone?: NoticeTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' || tone === 'warn' ? 'alert' : 'status'}
      className={cx('flex items-start gap-3 rounded-[10px] border px-3.5 py-3', NOTICE_TONE[tone])}
    >
      <svg className={cx('mt-0.5 h-4 w-4 shrink-0', NOTICE_ICON[tone])} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d={NOTICE_PATH[tone]} />
      </svg>
      <div className="min-w-0 flex-1 text-[12px] leading-relaxed text-[#d6dfe9]">
        {title && <p className="text-[13px] font-medium text-[#eef3f8]">{title}</p>}
        {children && <div className={cx(Boolean(title) && 'mt-0.5 text-[#8d9cac]')}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="px-6 py-12 text-left sm:text-center">
      <p className="font-display text-[20px] leading-tight tracking-display text-[#d6dfe9]">{title}</p>
      {description && <p className="mx-auto mt-2 max-w-[48ch] text-[13px] leading-relaxed text-[#8d9cac]">{description}</p>}
      {action && <div className="mt-5 flex sm:justify-center">{action}</div>}
    </div>
  );
}

/** Skeleton lines while a local command resolves. */
export function LoadingRows({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 px-4 py-5">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="h-3.5 animate-pulse rounded-md bg-[rgba(214,228,243,0.06)] motion-reduce:animate-none"
          style={{ width: `${88 - i * 14}%` }}
        />
      ))}
      <span className="sr-only">{label}…</span>
    </div>
  );
}

// ─── Controls ───────────────────────────────────────────────────────────────

/** Compact control styles so inputs and selects sit cleanly inside a row. */
export const rowInputClass =
  'h-9 rounded-md border bg-[#070b10] px-3 text-[13px] text-[#eef3f8] placeholder:text-[#627181] ' +
  'border-[rgba(214,228,243,0.12)] hover:border-[rgba(214,228,243,0.2)] focus:border-[#f7a41d] ' +
  'focus-visible:rounded-md transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50';
export const rowSelectClass = `${rowInputClass} appearance-none cursor-pointer pr-8`;

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary:
    'bg-[#f7a41d] text-[#1b1203] hover:bg-[#e0920f] font-semibold [&:disabled:not([aria-busy])]:bg-[rgba(214,228,243,0.07)] [&:disabled:not([aria-busy])]:text-[#627181] [&:disabled:not([aria-busy])]:opacity-100',
  secondary:
    'bg-[#1c2733] text-[#d6dfe9] border border-[rgba(214,228,243,0.12)] hover:bg-[#263242] hover:border-[rgba(214,228,243,0.2)] font-medium',
  ghost: 'text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.06)] font-medium',
  danger:
    'text-[#e07070] border border-[rgba(224,112,112,0.4)] hover:bg-[rgba(224,112,112,0.10)] hover:border-[rgba(224,112,112,0.6)] font-medium',
};

export interface KitButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, KitButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, disabled, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[10px] text-[13px] transition-colors focus-visible:rounded-[10px] motion-reduce:transition-none',
        'disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-8 px-3' : 'h-9 px-4',
        BUTTON_VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
});

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cx(rowInputClass, 'w-full min-w-0', className)} {...rest} />;
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea(
  { className, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={cx(
        'min-h-[84px] w-full rounded-md border bg-[#070b10] px-3 py-2.5 text-[13px] leading-relaxed text-[#eef3f8] placeholder:text-[#627181]',
        'border-[rgba(214,228,243,0.12)] hover:border-[rgba(214,228,243,0.2)] focus:border-[#f7a41d] focus-visible:rounded-md',
        'resize-y transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...rest}
    />
  );
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cx('relative inline-block max-w-full', className)}>
      <select className={cx(rowSelectClass, 'w-full')} {...rest}>
        {children}
      </select>
      <ChevronIcon className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8d9cac]" />
    </span>
  );
}

/** Password-style input with a reveal toggle. Never logs or echoes the value. */
export const SecretInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { revealLabel?: string }
>(function SecretInput({ className, revealLabel = 'Show key', disabled, ...rest }, ref) {
  const [shown, setShown] = useState(false);
  return (
    <span className={cx('relative inline-flex min-w-0 max-w-full items-center', className)}>
      <input
        ref={ref}
        type={shown ? 'text' : 'password'}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        className={cx(rowInputClass, 'w-full pr-10 font-mono text-[12px]')}
        {...rest}
      />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        disabled={disabled}
        aria-pressed={shown}
        aria-label={shown ? revealLabel.replace('Show', 'Hide') : revealLabel}
        className="absolute right-1 flex h-7 w-7 items-center justify-center rounded-md text-[#8d9cac] transition-colors hover:text-[#eef3f8] focus-visible:rounded-md disabled:opacity-50"
      >
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          {shown ? (
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
          ) : (
            <>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
            </>
          )}
        </svg>
      </button>
    </span>
  );
});

export function Toggle({
  checked,
  onChange,
  label,
  id,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:rounded-full motion-reduce:transition-none',
        'disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'border-[#f7a41d] bg-[#f7a41d]' : 'border-[rgba(214,228,243,0.16)] bg-[#1c2733]',
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'inline-block h-3.5 w-3.5 rounded-full transition-transform motion-reduce:transition-none',
          checked ? 'translate-x-[18px] bg-[#1b1203]' : 'translate-x-[3px] bg-[#8d9cac]',
        )}
      />
    </button>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

/** Radiogroup with arrow-key movement. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
}: {
  value: T;
  onChange: (next: T) => void;
  options: SegmentOption<T>[];
  label: string;
  disabled?: boolean;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((o, i) => (!o.disabled ? i : -1)).filter((i) => i >= 0);

  const move = (from: number, dir: 1 | -1) => {
    const pos = enabled.indexOf(from);
    const next = enabled[(pos + dir + enabled.length) % enabled.length];
    if (next === undefined) return;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex max-w-full rounded-[10px] border border-[rgba(214,228,243,0.12)] bg-[#070b10] p-0.5"
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            disabled={disabled || opt.disabled}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(i, -1);
              }
            }}
            className={cx(
              'h-8 whitespace-nowrap rounded-lg px-3 text-[12px] font-medium transition-colors focus-visible:rounded-lg motion-reduce:transition-none',
              'disabled:cursor-not-allowed disabled:opacity-40',
              active
                ? 'bg-[#263242] text-[#eef3f8] shadow-[inset_0_0_0_1px_rgba(247,164,29,0.55)]'
                : 'text-[#8d9cac] hover:text-[#eef3f8]',
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Native range input in the sodium accent; always paired with a visible readout. */
export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  id,
  disabled,
  valueText,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (next: number) => void;
  label: string;
  id?: string;
  disabled?: boolean;
  valueText?: string;
}) {
  return (
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={Math.min(max, Math.max(min, value))}
      disabled={disabled}
      aria-label={label}
      aria-valuetext={valueText}
      onChange={(e) => {
        const next = Number(e.target.value);
        if (Number.isFinite(next)) onChange(next);
      }}
      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[rgba(214,228,243,0.14)] accent-[#f7a41d] disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#f7a41d] [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[#f7a41d]"
    />
  );
}

/** Labelled form field for stacked forms (SSO, deployment, invites). */
export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="mb-1.5 block text-[12px] font-medium text-[#d6dfe9]">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="mt-1.5 text-[12px] text-[#e07070]">
          {error}
        </p>
      ) : (
        hint && <p className="mt-1.5 text-[12px] leading-relaxed text-[#8d9cac]">{hint}</p>
      )}
    </div>
  );
}

// ─── Tables ─────────────────────────────────────────────────────────────────

export const thClass = 'whitespace-nowrap px-4 py-2.5 text-left text-[12px] font-medium text-[#8d9cac]';
export const tdClass = 'px-4 py-3 text-[13px] text-[#d6dfe9] align-middle';

/** Scrolls horizontally instead of overflowing at narrow widths. */
export function TableShell({ children, caption }: { children: ReactNode; caption?: string }) {
  return (
    <div className="overflow-x-auto rounded-[10px] border border-[rgba(214,228,243,0.09)] bg-[#101820]">
      <table className="w-full min-w-[560px] border-collapse">
        {caption && <caption className="sr-only">{caption}</caption>}
        {children}
      </table>
    </div>
  );
}

/** Hairline-divided figures — big numbers in display type, labels beneath. */
export function StatStrip({ items }: { items: Array<{ label: string; value: ReactNode; hint?: string }> }) {
  return (
    <dl className="grid grid-cols-2 gap-y-6 border-y border-[rgba(214,228,243,0.07)] py-5 sm:grid-cols-4">
      {items.map((it, i) => (
        <div
          key={it.label}
          className={cx('min-w-0 px-0 sm:px-5', i > 0 && 'sm:border-l sm:border-[rgba(214,228,243,0.07)]', i === 0 && 'sm:pl-0')}
        >
          <dd className="font-display text-[28px] leading-none tabular-nums text-[#eef3f8]">{it.value}</dd>
          <dt className="mt-2 text-[12px] text-[#8d9cac]">{it.label}</dt>
          {it.hint && <p className="mt-0.5 text-[11px] text-[#627181]">{it.hint}</p>}
        </div>
      ))}
    </dl>
  );
}

// ─── Dialog ─────────────────────────────────────────────────────────────────

/** In-app confirmation (native confirm() is unreliable inside the desktop webview). */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  tone = 'danger',
  busy = false,
  requireText,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  /** For irreversible actions: the user must type this exact word to enable the confirm button. */
  requireText?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!open) return;
    setTyped('');
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-desc"
        className="w-full max-w-[420px] rounded-[14px] border border-[rgba(214,228,243,0.12)] bg-[#151e27] p-5 shadow-2xl"
      >
        <h2 id="confirm-title" className="text-[16px] font-semibold text-[#eef3f8]">
          {title}
        </h2>
        <div id="confirm-desc" className="mt-2 text-[13px] leading-relaxed text-[#8d9cac]">
          {description}
        </div>
        {requireText && (
          <div className="mt-4">
            <label htmlFor="confirm-typed" className="mb-1.5 block text-[12px] text-[#d6dfe9]">
              Type <span className="font-mono text-[#eef3f8]">{requireText}</span> to confirm
            </label>
            <TextInput id="confirm-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button ref={cancelRef} variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={busy}
            disabled={Boolean(requireText) && typed.trim().toLowerCase() !== requireText!.toLowerCase()}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Sticky bar shown while a form has unsaved edits, or while saving / after a failed save. */
export function UnsavedBar({
  dirty,
  state,
  error,
  onSave,
  onDiscard,
  message = 'You have unsaved changes',
  savedMessage = 'Changes saved.',
}: {
  dirty: boolean;
  state: SaveState;
  error?: string | null;
  onSave: () => void;
  onDiscard: () => void;
  message?: string;
  savedMessage?: string;
}) {
  if (!dirty && state === 'idle') return null;
  if (!dirty && state === 'saved') {
    return (
      <div className="sticky bottom-0 z-10 mt-8 flex items-center gap-2 rounded-[10px] border border-[rgba(95,211,179,0.28)] bg-[#151e27]/95 px-4 py-3 text-[13px] text-[#5fd3b3] backdrop-blur-sm" role="status" aria-live="polite">
        <CheckIcon className="h-4 w-4" />
        {savedMessage}
      </div>
    );
  }
  return (
    <div className="sticky bottom-0 z-10 mt-8 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[rgba(214,228,243,0.14)] bg-[#151e27]/95 px-4 py-3 shadow-[0_-12px_24px_-12px_rgba(0,0,0,0.6)] backdrop-blur-sm">
      <div role="status" aria-live="polite" className="min-w-0 text-[13px] text-[#d6dfe9]">
        {state === 'error' ? (
          <span className="text-[#e07070]">Couldn’t save: {error || 'unknown error'}. Check the values and try again.</span>
        ) : (
          message
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button variant="ghost" onClick={onDiscard} disabled={state === 'saving'}>
          Discard
        </Button>
        <Button variant="primary" onClick={onSave} loading={state === 'saving'}>
          {state === 'saving' ? 'Saving…' : state === 'error' ? 'Try again' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}
