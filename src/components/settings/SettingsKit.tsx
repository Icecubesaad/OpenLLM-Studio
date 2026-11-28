import {
  Children,
  cloneElement,
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  isValidElement,
  useMemo,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';

/**
 * Settings design kit; one restrained system for settings, licence and admin
 * surfaces. Flat canvas, 1px hairlines, one bright-neutral fill for the single
 * primary action. No tinted wells, no glow, no icon tiles, no nested cards.
 * Depth is a rule; state is weight and value, not decoration.
 */

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Calm wording for failures that are not the user's doing. */
export function friendlyError(raw: string): string {
  const text = raw.replace(/^Error:\s*/i, '').trim();
  if (/^Command [a-z0-9_]+ not found$/i.test(text) || /not allowed.*(command|acl)/i.test(text)) {
    return 'This feature isn’t available in this build of Studio. Update Studio, then try again.';
  }
  return text || 'Something went wrong.';
}

/** Turn whatever a Tauri command rejected with into a one-line message. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return friendlyError(e.message);
  if (typeof e === 'string') return friendlyError(e);
  if (e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string') {
    return friendlyError((e as { message: string }).message);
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

/** True only once `flag` has been on for `ms`; keeps loading effects off short waits. */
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
    <span role="status" aria-live="polite" className="inline-flex min-h-[20px] items-center text-[13px]">
      {state === 'saving' && <span className="text-ink-muted">{savingText}</span>}
      {state === 'saved' && (
        <span className="inline-flex items-center gap-1.5 text-ink">
          <CheckIcon className="h-3.5 w-3.5" />
          {savedText}
        </span>
      )}
      {state === 'error' && (
        <span className="text-ink">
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

const ICON_PATHS = {
  cog: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z',
  user: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
  users: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z',
  globe: 'M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9',
  shield: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z',
  key: 'M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z',
  cube: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4',
  folder: 'M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z',
  server: 'M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01',
  chip: 'M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z',
  bolt: 'M13 10V3L4 14h7v7l9-11h-7z',
  chart: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z',
  trend: 'M13 7h8m0 0v8m0-8l-8 8-4-4-6 6',
  lock: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z',
  document: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  download: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4',
  upload: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-13-8l4-4m0 0l4 4m-4-4v12',
  refresh: 'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15',
  support: 'M18.364 5.636l-3.536 3.536m0 5.656l3.536 3.536M9.172 9.172L5.636 5.636m3.536 9.192l-3.536 3.536M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-5 0a4 4 0 11-8 0 4 4 0 018 0z',
  search: 'M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z',
  clock: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  trash: 'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
  database: 'M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4',
  link: 'M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1',
  terminal: 'M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
  sparkle: 'M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z',
  sliders: 'M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4',
  id: 'M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0m-5 8a2 2 0 100-4 2 2 0 000 4zm0 0c1.306 0 2.417.835 2.83 2M9 14a3.001 3.001 0 00-2.83 2M15 11h3m-3 4h2',
  star: 'M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z',
  cloud: 'M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z',
  code: 'M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4',
  clipboard: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
  signal: 'M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0',
  external: 'M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14',
  plus: 'M12 4v16m8-8H4',
  bookmark: 'M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z',
  chat: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z',
  home: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6',
  inbox: 'M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4',
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  'check-circle': 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  warning: 'M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z',
  'alert-circle': 'M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  mail: 'M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z',
  logout: 'M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1',
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, className = 'h-4 w-4', strokeWidth = 1.8 }: IconProps & { name: IconName; strokeWidth?: number }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={ICON_PATHS[name]} />
    </svg>
  );
}

/**
 * Inline icon at text size. Kept as a named export so existing callers migrate
 * without a code change; it deliberately no longer draws a tile or a tinted
 * square behind the glyph.
 */
export function IconTile({
  name,
  size = 'md',
  className,
}: {
  name: IconName;
  /** Retained for API compatibility; tone never adds colour or a surface. */
  tone?: 'coral' | 'neutral' | 'ok' | 'warn' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  return <Icon name={name} className={cx(size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-5 w-5' : 'h-[18px] w-[18px]', 'shrink-0 text-current', className)} />;
}

// ─── Layout ─────────────────────────────────────────────────────────────────

/** Page title; one restrained display line, a context sentence, then the rules. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Retained for API compatibility; headings never carry an icon tile. */
  icon?: IconName;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-canvas-hairline pb-4">
      <div className="min-w-0">
        <h1 className="font-display text-[26px] leading-tight tracking-display text-ink">{title}</h1>
        {description && <p className="mt-1 max-w-[62ch] text-[13px] leading-snug text-ink-muted">{description}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </header>
  );
}

/**
 * A ruled section: heading, one context sentence, then hairline-separated rows.
 * No panel fill, no radius, no icon tile; the rule is the container.
 */
export function Section({
  title,
  description,
  action,
  children,
  id,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  id?: string;
  /** Retained for API compatibility; ignored so headings stay typographic. */
  icon?: IconName;
  className?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cx('mt-8 border-t border-canvas-hairline pt-5 first:mt-0 first:border-t-0 first:pt-0', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-[17px] font-semibold leading-snug tracking-tight text-ink">
            {title}
          </h2>
          {description && <p className="mt-1 max-w-[64ch] text-[13px] leading-snug text-ink-muted">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}

/** Subheading without a body, for callers that render their own rows. */
export function GroupHeader({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode; icon?: IconName }) {
  return (
    <div className="mb-2 mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 first:mt-0">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
        {hint && <p className="mt-0.5 max-w-[64ch] text-[13px] leading-snug text-ink-muted">{hint}</p>}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

/** A ruled run of form rows; a top hairline, no inset well, no rounding. */
export function SettingsGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('border-t border-canvas-hairline', className)}>{children}</div>;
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
      <div className="flex flex-wrap items-center gap-2">
        {labelFor ? (
          <label htmlFor={labelFor} className="text-[13.5px] font-medium text-ink">
            {title}
          </label>
        ) : (
          <div className="text-[13.5px] font-medium text-ink">{title}</div>
        )}
        {badge}
      </div>
      {description && <p className="mt-0.5 max-w-[60ch] text-[12.5px] leading-snug text-ink-muted">{description}</p>}
    </div>
  );
  if (stack) {
    return (
      <div className="border-t border-canvas-hairline py-3 first:border-t-0">
        {text}
        {children && <div className="mt-2">{children}</div>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-canvas-hairline py-3 first:border-t-0">
      {text}
      {children && <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>}
    </div>
  );
}

/** Muted footnote under a group. */
export function GroupFootnote({ children }: { children: ReactNode }) {
  return <p className="mt-2 max-w-[64ch] text-[12.5px] leading-snug text-ink-faint">{children}</p>;
}

/** A keyboard cap shown next to a real shortcut label. Never used alone. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[22px] items-center justify-center border border-canvas-hairline bg-canvas-elevated px-1.5 py-0.5 font-mono text-[11px] leading-none text-ink-soft">
      {children}
    </kbd>
  );
}

/** One flat, hairline-bordered surface. The only card family in the system. */
export function Panel({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'danger' | 'accent';
  className?: string;
}) {
  // Tone never paints a fill or a tint; it only chooses the rule weight.
  const toneClass = tone === 'danger' ? 'border-canvas-hairline-strong' : 'border-canvas-hairline';
  return <div className={cx('border bg-canvas p-5', toneClass, className)}>{children}</div>;
}

/** Destructive actions live here, apart from everyday controls. */
export function DangerZone({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <Panel tone="danger">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h3 className="text-[14px] font-semibold tracking-tight text-ink">{title}</h3>
          <p className="mt-1 max-w-[60ch] text-[12.5px] leading-relaxed text-ink-muted">{description}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
      </div>
    </Panel>
  );
}

// ─── Notices & status ───────────────────────────────────────────────────────

export type KitTone = 'neutral' | 'ok' | 'accent' | 'warn' | 'danger';

const TONE_TEXT: Record<KitTone, string> = {
  neutral: 'text-ink-muted',
  ok: 'text-ink',
  accent: 'text-ink',
  warn: 'text-ink',
  danger: 'text-ink',
};

/** Hairline status label; no dot, no tint, state carried by the word. */
export function StatusPill({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: KitTone;
  children: ReactNode;
  className?: string;
  /** Retained for API compatibility; decorative dots are gone. */
  dot?: boolean;
}) {
  return (
    <span className={cx('inline-flex shrink-0 items-center whitespace-nowrap border border-canvas-hairline px-2 py-0.5 text-[12px] font-medium', TONE_TEXT[tone], className)}>
      {children}
    </span>
  );
}

/** Plain text status for dense rows. */
export function StatusText({ tone = 'neutral', children }: { tone?: KitTone; children: ReactNode }) {
  return <span className={cx('text-[12.5px] font-medium', TONE_TEXT[tone])}>{children}</span>;
}

/** A hairline-breadcrumb trail for detail views. Only real navigations are buttons. */
export function Breadcrumb({ items }: { items: Array<{ label: string; onClick?: () => void }> }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-5 min-w-0">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
        {items.map((item, i) => {
          const isCurrent = i === items.length - 1;
          return (
            <li key={`${item.label}-${i}`} className="flex min-w-0 items-center gap-x-2">
              {i > 0 && <span aria-hidden="true" className="text-ink-faint">/</span>}
              {item.onClick ? (
                <button
                  type="button"
                  onClick={item.onClick}
                  className="max-w-full truncate text-ink-muted transition-colors hover:text-ink motion-reduce:transition-none"
                >
                  {item.label}
                </button>
              ) : (
                <span
                  aria-current={isCurrent ? 'page' : undefined}
                  className={cx(
                    'max-w-full truncate',
                    isCurrent ? 'border-b border-canvas-hairline-strong pb-0.5 font-medium text-ink' : 'text-ink-muted',
                  )}
                >
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Segmented micro-bar for real limits, with the value written out beneath it.
 * All segments are greys; tone only changes the neutral border weight, never
 * a hue or a bright fill.
 */
export function Meter({
  value,
  max,
  label,
  tone = 'accent',
  caption,
  className,
}: {
  value: number;
  max: number;
  label: string;
  /** Urgent tones thicken the rule; the bar itself stays greys only. */
  tone?: 'accent' | 'ok' | 'warn' | 'danger';
  /** Visible limit text, for example "4 of 10 seats used". */
  caption?: string;
  className?: string;
}) {
  const urgent = tone === 'warn' || tone === 'danger';
  const effectiveMax = Math.max(0, max);
  const current = Math.min(Math.max(0, value), effectiveMax);
  const count = 14;
  const filled = effectiveMax > 0 ? Math.round((current / effectiveMax) * count) : 0;
  return (
    <div className={cx('min-w-0', className)}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={effectiveMax}
        aria-valuenow={current}
        className={cx('flex h-1.5 gap-px border bg-canvas p-px', urgent ? 'border-canvas-hairline-strong' : 'border-canvas-hairline')}
      >
        {Array.from({ length: count }, (_, i) => (
          <span key={i} aria-hidden="true" className={cx('min-w-0 flex-1', i < filled ? 'bg-ink-soft' : 'bg-canvas-elevated')} />
        ))}
      </div>
      <p className="mt-1.5 text-[12px] tabular-nums text-ink-muted">{caption ?? `${current} of ${effectiveMax}`}</p>
    </div>
  );
}

type NoticeTone = 'info' | 'ok' | 'warn' | 'danger';

/** Inline message: a hairline rule and plain text. No tint, no glow, no tile. */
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
  const urgent = tone === 'danger' || tone === 'warn';
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      className={cx(
        'flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-t py-3',
        urgent ? 'border-canvas-hairline-strong' : 'border-canvas-hairline',
      )}
    >
      <div className="min-w-0 flex-1 basis-[220px] text-[13px] leading-relaxed text-ink-muted">
        {title && (
          <p className={cx('text-[13.5px] text-ink', urgent ? 'font-semibold' : 'font-medium')}>{title}</p>
        )}
        {children && <div className={cx(Boolean(title) && 'mt-1')}>{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  compact = false,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Retained for API compatibility; empty states are text-led. */
  icon?: IconName;
  compact?: boolean;
}) {
  return (
    <div className={cx('flex flex-col items-center px-6 text-center', compact ? 'py-8' : 'py-12')}>
      <p className="font-display text-[20px] leading-tight tracking-display text-ink">{title}</p>
      {description && <p className="mx-auto mt-2 max-w-[46ch] text-[13px] leading-relaxed text-ink-muted">{description}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

/** Skeleton lines while a local command resolves. */
export function LoadingRows({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-2.5 border-y border-canvas-hairline py-5">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="h-px animate-pulse bg-canvas-hairline motion-reduce:animate-none"
          style={{ width: `${88 - i * 14}%` }}
        />
      ))}
      <span className="sr-only">{label}…</span>
    </div>
  );
}

// ─── Controls ───────────────────────────────────────────────────────────────

/** Flat input: hairline border, no inset well, no glow, legible when disabled. */
export const rowInputClass =
  'h-9 border border-canvas-hairline bg-canvas px-3 text-[13.5px] text-ink placeholder:text-ink-faint ' +
  'hover:border-canvas-hairline-strong focus:border-coral focus:outline-none ' +
  'transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:border-canvas-hairline disabled:bg-canvas-elevated disabled:text-ink-muted';
export const rowSelectClass = `${rowInputClass} appearance-none cursor-pointer pr-9`;

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

/** One primary fill, one outline, two quiet variants. Disabled stays readable. */
const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary:
    'border border-coral bg-coral font-medium text-canvas hover:border-coral-strong hover:bg-coral-strong ' +
    'disabled:border-canvas-hairline-strong disabled:bg-canvas-elevated disabled:text-ink-soft disabled:opacity-100',
  secondary:
    'border border-canvas-hairline bg-transparent font-medium text-ink hover:border-coral hover:bg-canvas-elevated ' +
    'disabled:border-canvas-hairline disabled:bg-transparent disabled:text-ink-muted',
  ghost:
    'border border-transparent bg-transparent font-medium text-ink-muted hover:bg-canvas-elevated hover:text-ink ' +
    'disabled:text-ink-muted',
  danger:
    'border border-canvas-hairline bg-transparent font-medium text-ink hover:border-coral hover:bg-canvas-elevated ' +
    'disabled:border-canvas-hairline disabled:text-ink-muted',
};

const TouchTargetContext = createContext(false);

/**
 * Opt a surface into 44px minimum touch targets for its buttons. Scoped
 * (onboarding only by default) so the shared compact `sm` size keeps its
 * original 32px height everywhere else.
 */
export function TouchTargetProvider({ children }: { children: ReactNode }) {
  return <TouchTargetContext.Provider value={true}>{children}</TouchTargetContext.Provider>;
}

export interface KitButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, KitButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, disabled, className, children, type = 'button', ...rest },
  ref,
) {
  const largeTouchTarget = useContext(TouchTargetContext);
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap text-[13px] transition-colors motion-reduce:transition-none',
        'disabled:cursor-not-allowed',
        size === 'sm' ? 'h-8 px-3 !text-[12.5px]' : 'h-9 px-4',
        largeTouchTarget && 'min-h-11',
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
        'min-h-[84px] w-full border border-canvas-hairline bg-canvas px-3 py-2.5 text-[13.5px] leading-relaxed text-ink placeholder:text-ink-faint',
        'hover:border-canvas-hairline-strong focus:border-coral focus:outline-none',
        'resize-y transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:border-canvas-hairline disabled:bg-canvas-elevated disabled:text-ink-muted',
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
      <ChevronIcon className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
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
        className={cx(rowInputClass, 'w-full pr-11 font-mono text-[12.5px]')}
        {...rest}
      />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        disabled={disabled}
        aria-pressed={shown}
        aria-label={shown ? revealLabel.replace('Show', 'Hide') : revealLabel}
        className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-canvas-hairline hover:text-ink focus-visible:rounded-lg disabled:opacity-50"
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
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors motion-reduce:transition-none',
        'disabled:cursor-not-allowed disabled:border-canvas-hairline disabled:bg-canvas-elevated disabled:opacity-60',
        checked ? 'border-canvas-hairline-strong bg-canvas-elevated' : 'border-canvas-hairline-strong bg-canvas',
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'inline-block h-3.5 w-3.5 rounded-full transition-transform motion-reduce:transition-none',
          checked ? 'translate-x-[18px] bg-ink' : 'translate-x-[3px] bg-ink-muted',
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
      className="inline-flex max-w-full border border-canvas-hairline bg-canvas p-0.5"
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
              'h-8 whitespace-nowrap px-3.5 text-[13px] transition-colors motion-reduce:transition-none',
              'disabled:cursor-not-allowed disabled:text-ink-muted',
              active
                ? 'border border-canvas-hairline bg-canvas-elevated font-medium text-ink'
                : 'border border-transparent font-normal text-ink-muted hover:text-ink',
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
  const clamped = Math.min(max, Math.max(min, value));
  return (
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={clamped}
      disabled={disabled}
      aria-label={label}
      aria-valuetext={valueText}
      onChange={(e) => {
        const next = Number(e.target.value);
        if (Number.isFinite(next)) onChange(next);
      }}
      className="h-1.5 w-full cursor-pointer appearance-none border border-canvas-hairline bg-canvas accent-coral disabled:cursor-not-allowed disabled:bg-canvas-elevated [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-coral [&::-webkit-slider-thumb]:bg-coral [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-solid [&::-moz-range-thumb]:border-coral [&::-moz-range-thumb]:bg-coral"
    />
  );
}

/** Props handed to a render-prop Field child so the control can reference its message. */
export interface FieldRenderProps {
  /** id of the rendered hint/error message; pass to the control's aria-describedby. */
  describedBy?: string;
}

/**
 * Labelled form field for stacked forms (SSO, deployment, invites).
 *
 * The hint/error message gets a generated id and is linked to the control:
 * normal element children receive `aria-describedby` automatically, and
 * render-prop children can read `describedBy` explicitly. Errors keep
 * `role="alert"` so assistive tech announces them.
 */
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
  children: ReactNode | ((props: FieldRenderProps) => ReactNode);
  className?: string;
}) {
  const messageId = useId();
  const describedBy = error || hint ? messageId : undefined;

  let body: ReactNode;
  if (typeof children === 'function') {
    body = children({ describedBy });
  } else if (describedBy) {
    body = Children.map(children, (child) => {
      if (!isValidElement<Record<string, unknown>>(child)) return child;
      const existing = child.props['aria-describedby'];
      const combined = [typeof existing === 'string' ? existing : undefined, describedBy]
        .filter(Boolean)
        .join(' ');
      return cloneElement(child, { 'aria-describedby': combined });
    });
  } else {
    body = children;
  }

  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-medium text-ink-soft">
        {label}
      </label>
      {body}
      {error ? (
        <p id={messageId} role="alert" className="mt-1.5 text-[12.5px] text-ink">
          {error}
        </p>
      ) : hint ? (
        <p id={messageId} className="mt-1.5 text-[12.5px] leading-relaxed text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

// ─── Tables ─────────────────────────────────────────────────────────────────

export const thClass = 'whitespace-nowrap px-4 py-3 text-left text-[12.5px] font-medium text-ink-muted';
export const tdClass = 'px-4 py-3.5 text-[13.5px] text-ink-soft align-middle';

/** Scrolls horizontally instead of overflowing at narrow widths. */
export function TableShell({ children, caption }: { children: ReactNode; caption?: string }) {
  return (
    <div className="overflow-x-auto border border-canvas-hairline bg-canvas">
      <table className="w-full min-w-[560px] border-collapse">
        {caption && <caption className="sr-only">{caption}</caption>}
        {children}
      </table>
    </div>
  );
}

/** Compact ruled rows: label left, value right. No tiles, no hero metrics. */
export function StatStrip({ items }: { items: Array<{ label: string; value: ReactNode; hint?: string }> }) {
  return (
    <dl className="border-y border-canvas-hairline">
      {items.map((it) => (
        <div key={it.label} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-canvas-hairline py-2.5 last:border-b-0">
          <dt className="text-[12.5px] text-ink-muted">{it.label}</dt>
          <dd className="min-w-0 break-words text-[14px] font-medium tabular-nums text-ink">{it.value}</dd>
          {it.hint && <p className="w-full break-words text-[12px] leading-snug text-ink-muted">{it.hint}</p>}
        </div>
      ))}
    </dl>
  );
}

/**
 * Terminal-style window: a language label and a copy action in the header,
 * monospace body inside one hairline. No shadow, no window dots, no tint.
 * `children` lets the same frame hold an editable textarea.
 */
export function CodeWindow({
  language,
  label,
  value,
  children,
  className,
}: {
  language: string;
  label: string;
  value: string;
  children?: ReactNode;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Clipboard access can be denied in a webview; leave the text in place.
    }
  };

  return (
    <div className={cx('min-w-0 border border-canvas-hairline bg-canvas', className)}>
      <div className="flex items-center justify-between gap-3 border-b border-canvas-hairline px-3 py-2">
        <span className="text-[12px] text-ink-muted">{language}</span>
        <Button size="sm" variant="ghost" onClick={() => void copy()} disabled={!value} aria-label={`Copy ${label}`}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {children ?? (
        <div className="max-h-[280px] overflow-auto px-3 py-2.5">
          <pre className="whitespace-pre font-mono text-[12px] leading-relaxed text-ink-soft">{value}</pre>
        </div>
      )}
      <span role="status" aria-live="polite" className="sr-only">{copied ? `${label} copied` : ''}</span>
    </div>
  );
}

// ─── Dialog ─────────────────────────────────────────────────────────────────

/** Every dialog portal carries this marker, so a newer dialog never stacks on an older one. */
const MODAL_HOST_ATTR = 'data-modal-host';

/**
 * Shared modal plumbing: a portal outside the app root, focus moved in and
 * trapped, Escape to dismiss (unless `blocked` for in-flight work), focus
 * returned to the trigger, and the background made inert while open.
 */
export function useModalShell(
  open: boolean,
  onDismiss: () => void,
  blocked = false,
  initialFocusRef?: RefObject<HTMLElement | null>,
) {
  const host = useMemo(() => (typeof document === 'undefined' ? null : document.createElement('div')), []);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  const blockedRef = useRef(blocked);
  dismissRef.current = onDismiss;
  blockedRef.current = blocked;

  useEffect(() => {
    if (!host) return;
    host.setAttribute(MODAL_HOST_ATTR, '');
    document.body.appendChild(host);
    return () => {
      host.remove();
    };
  }, [host]);

  useEffect(() => {
    if (!open || !host) return;
    host.hidden = false;
    const returnTo = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const focusables = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    (initialFocusRef?.current ?? focusables()[0])?.focus();

    // One dialog at a time: retire any earlier host instead of stacking panes.
    const hiddenHosts: HTMLElement[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[${MODAL_HOST_ATTR}]`))) {
      if (el === host || el.hidden) continue;
      el.hidden = true;
      hiddenHosts.push(el);
    }

    const inertEls: HTMLElement[] = [];
    for (const el of Array.from(document.body.children) as HTMLElement[]) {
      if (el === host) continue;
      if (!el.hasAttribute('inert')) {
        el.setAttribute('inert', '');
        inertEls.push(el);
      }
    }

    const onKey = (e: KeyboardEvent) => {
      if (host.hidden) return;
      if (e.key === 'Escape') {
        if (blockedRef.current) return;
        e.preventDefault();
        dismissRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog?.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog?.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      inertEls.forEach((el) => el.removeAttribute('inert'));
      hiddenHosts.forEach((el) => {
        el.hidden = false;
      });
      if (returnTo && document.contains(returnTo)) returnTo.focus();
    };
  }, [open, host, initialFocusRef]);

  return { host, dialogRef };
}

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
  const { host, dialogRef } = useModalShell(open, onCancel, busy, cancelRef);
  useEffect(() => {
    if (open) setTyped('');
  }, [open]);

  if (!open || !host) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-desc"
        className="flex max-h-[calc(100vh-3rem)] w-full max-w-[576px] flex-col border border-canvas-hairline bg-canvas-surface"
      >
        <div className="shrink-0 border-b border-canvas-hairline px-6 py-5">
          <h2 id="confirm-title" className="text-[17px] font-semibold tracking-tight text-ink">
            {title}
          </h2>
          <div id="confirm-desc" className="mt-1.5 text-[13px] leading-relaxed text-ink-muted">
            {description}
            {tone === 'danger' && <p className="mt-2 font-medium text-ink">This cannot be undone.</p>}
          </div>
        </div>
        {requireText && (
          <div className="min-h-0 overflow-y-auto px-6 py-5">
            <label htmlFor="confirm-typed" className="mb-1.5 block text-[12.5px] text-ink-muted">
              Type <span className="font-mono text-ink">{requireText}</span> to confirm
            </label>
            <TextInput id="confirm-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
        )}
        <div className="flex shrink-0 justify-end gap-2 border-t border-canvas-hairline px-6 py-4">
          <Button ref={cancelRef} variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            loading={busy}
            disabled={Boolean(requireText) && typed.trim().toLowerCase() !== requireText!.toLowerCase()}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    host,
  );
}

/** Floating bar shown while a form has unsaved edits, or while saving / after a failed save. */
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
      <div
        className="sticky bottom-0 z-10 mt-6 flex items-center gap-2.5 border border-canvas-hairline bg-canvas-surface px-4 py-3 text-[13px] text-ink"
        role="status"
        aria-live="polite"
      >
        <CheckIcon className="h-4 w-4" />
        {savedMessage}
      </div>
    );
  }
  return (
    <div className="sticky bottom-0 z-10 mt-6 flex flex-wrap items-center justify-between gap-3 border border-canvas-hairline bg-canvas-surface px-4 py-3">
      <div role="status" aria-live="polite" className="flex min-w-0 items-center gap-2.5 text-[13px] text-ink-soft">
        {state === 'error' ? (
          <span className="text-ink">Couldn’t save: {error || 'unknown error'}. Check the values and try again.</span>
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
