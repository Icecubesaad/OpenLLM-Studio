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
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

/**
 * Settings design kit — one small system for every settings, licence and admin
 * surface. Soft warm-dark panels with a titled header, rounded controls, coral
 * only for the primary action / active state / focus, green only for "healthy".
 * Radii: 18 panels, 12 controls and inputs, full for chips and toggles.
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
    <span role="status" aria-live="polite" className="inline-flex min-h-[20px] items-center text-[13px]">
      {state === 'saving' && <span className="text-[#a09d96]">{savingText}</span>}
      {state === 'saved' && (
        <span className="inline-flex items-center gap-1.5 text-[#7ac090]">
          <CheckIcon className="h-3.5 w-3.5" />
          {savedText}
        </span>
      )}
      {state === 'error' && (
        <span className="text-[#ec8a86]">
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

const TILE_TONE = {
  coral: 'bg-[rgba(193,95,60,0.14)] text-[#D47A5A] shadow-[inset_0_1px_0_rgba(250,249,245,0.08),0_0_0_1px_rgba(193,95,60,0.2)]',
  neutral: 'bg-[rgba(250,249,245,0.06)] text-[#b3b0a8] shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_0_0_1px_rgba(250,249,245,0.06)]',
  ok: 'bg-[rgba(122,192,144,0.13)] text-[#7ac090] shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_0_0_1px_rgba(122,192,144,0.2)]',
  warn: 'bg-[rgba(212,168,67,0.13)] text-[#d4a843] shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_0_0_1px_rgba(212,168,67,0.22)]',
  danger: 'bg-[rgba(224,112,112,0.14)] text-[#e07070] shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_0_0_1px_rgba(224,112,112,0.22)]',
} as const;

const TILE_SIZE = {
  sm: 'h-8 w-8 rounded-[10px]',
  md: 'h-10 w-10 rounded-xl',
  lg: 'h-12 w-12 rounded-2xl',
} as const;

/** Rounded icon tile — the one place an icon gets its own surface. */
export function IconTile({
  name,
  tone = 'coral',
  size = 'md',
  className,
}: {
  name: IconName;
  tone?: keyof typeof TILE_TONE;
  size?: keyof typeof TILE_SIZE;
  className?: string;
}) {
  return (
    <span className={cx('flex shrink-0 items-center justify-center', TILE_SIZE[size], TILE_TONE[tone], className)}>
      <Icon name={name} className={size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-6 w-6' : 'h-5 w-5'} />
    </span>
  );
}

// ─── Layout ─────────────────────────────────────────────────────────────────

/** Page title — the one place display type is used on a settings screen. */
export function PageHeader({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="flex min-w-0 items-center gap-4">
        {icon && <IconTile name={icon} size="lg" />}
        <div className="min-w-0">
          <h1 className="font-display text-[34px] leading-[1.08] tracking-display text-[#faf9f5]">{title}</h1>
          {description && <p className="mt-2 max-w-[62ch] text-[14px] leading-relaxed text-[#a09d96]">{description}</p>}
        </div>
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </header>
  );
}

/** A soft panel with a titled header: icon tile, title, helper text, optional action. */
export function Section({
  title,
  description,
  action,
  children,
  id,
  icon,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  id?: string;
  icon?: IconName;
  className?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cx('panel mt-6 p-5 first:mt-0 sm:p-6', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-[260px] items-start gap-3.5">
          {icon && <IconTile name={icon} />}
          <div className="min-w-0">
            <h2 id={headingId} className="text-[16px] font-semibold leading-snug text-[#faf9f5]">
              {title}
            </h2>
            {description && <p className="mt-1 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">{description}</p>}
          </div>
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </section>
  );
}

/** Section header without a body, for sections that render their own rows. */
export function GroupHeader({
  title,
  hint,
  action,
  icon,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
}) {
  return (
    <div className="mb-3 mt-8 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 first:mt-0">
      <div className="flex min-w-0 items-start gap-3">
        {icon && <IconTile name={icon} size="sm" />}
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-[#faf9f5]">{title}</h2>
          {hint && <p className="mt-0.5 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">{hint}</p>}
        </div>
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

/** Rows sit in a soft inset well; a faint divider separates them. */
export function SettingsGroup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        'rounded-2xl border border-[rgba(250,249,245,0.05)] bg-[rgba(14,14,13,0.4)] px-4 shadow-[inset_0_1px_2px_rgba(0,0,0,0.25)] sm:px-5',
        className,
      )}
    >
      {children}
    </div>
  );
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
          <label htmlFor={labelFor} className="text-[14px] font-medium text-[#f1ede5]">
            {title}
          </label>
        ) : (
          <div className="text-[14px] font-medium text-[#f1ede5]">{title}</div>
        )}
        {badge}
      </div>
      {description && <p className="mt-1 max-w-[60ch] text-[13px] leading-relaxed text-[#a09d96]">{description}</p>}
    </div>
  );
  if (stack) {
    return (
      <div className="border-t border-[rgba(250,249,245,0.06)] py-4 first:border-t-0">
        {text}
        {children && <div className="mt-3">{children}</div>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[rgba(250,249,245,0.06)] py-4 first:border-t-0">
      {text}
      {children && <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>}
    </div>
  );
}

/** Muted footnote under a group. */
export function GroupFootnote({ children }: { children: ReactNode }) {
  return <p className="mt-3 max-w-[64ch] text-[12.5px] leading-relaxed text-[#8a877f]">{children}</p>;
}

/** Soft nested card for a focal object (plan, form, danger zone). */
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
      ? 'rounded-2xl border border-[rgba(224,112,112,0.26)] bg-[linear-gradient(180deg,rgba(224,112,112,0.1)_0%,rgba(224,112,112,0.04)_100%)]'
      : tone === 'accent'
        ? 'panel-warm !rounded-2xl'
        : 'rounded-2xl border border-[rgba(250,249,245,0.08)] bg-[linear-gradient(180deg,rgba(250,249,245,0.055)_0%,rgba(250,249,245,0.025)_100%)] shadow-[inset_0_1px_0_rgba(250,249,245,0.04)]';
  return <div className={cx('p-4 sm:p-5', toneClass, className)}>{children}</div>;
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
        <div className="flex min-w-0 flex-1 basis-[260px] items-start gap-3.5">
          <IconTile name="warning" tone="danger" />
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[#faf9f5]">{title}</h3>
            <p className="mt-1 max-w-[60ch] text-[13px] leading-relaxed text-[#a09d96]">{description}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
      </div>
    </Panel>
  );
}

// ─── Notices & status ───────────────────────────────────────────────────────

export type KitTone = 'neutral' | 'ok' | 'accent' | 'warn' | 'danger';

const TONE_TEXT: Record<KitTone, string> = {
  neutral: 'text-[#a09d96]',
  ok: 'text-[#7ac090]',
  accent: 'text-[#D47A5A]',
  warn: 'text-[#d4a843]',
  danger: 'text-[#e07070]',
};
const TONE_DOT: Record<KitTone, string> = {
  neutral: 'bg-[#6c6a64]',
  ok: 'bg-[#7ac090]',
  accent: 'bg-[#C15F3C]',
  warn: 'bg-[#d4a843]',
  danger: 'bg-[#e07070]',
};
const TONE_PILL: Record<KitTone, string> = {
  neutral: 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.06)] text-[#b3b0a8]',
  ok: 'border-[rgba(122,192,144,0.25)] bg-[rgba(122,192,144,0.12)] text-[#7ac090]',
  accent: 'border-[rgba(193,95,60,0.3)] bg-[rgba(193,95,60,0.16)] text-[#f0c1b0]',
  warn: 'border-[rgba(212,168,67,0.28)] bg-[rgba(212,168,67,0.12)] text-[#d4a843]',
  danger: 'border-[rgba(224,112,112,0.28)] bg-[rgba(224,112,112,0.12)] text-[#ec8a86]',
};

/** Rounded status chip. */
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
    <span className={cx('inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[12px] font-medium', TONE_PILL[tone])}>
      {dot && <span className={cx('h-1.5 w-1.5 rounded-full', TONE_DOT[tone])} aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Coloured text status (no pill) for dense rows. */
export function StatusText({ tone = 'neutral', children }: { tone?: KitTone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-[13px] font-medium', TONE_TEXT[tone])}>
      <span className={cx('h-1.5 w-1.5 rounded-full', TONE_DOT[tone])} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Friendly progress bar — seats used, days left, disk used. */
export function Meter({
  value,
  max,
  label,
  tone = 'accent',
  className,
}: {
  value: number;
  max: number;
  label: string;
  tone?: 'accent' | 'ok' | 'warn' | 'danger';
  className?: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const fill =
    tone === 'ok'
      ? 'bg-[linear-gradient(90deg,#5fa377,#7ac090)]'
      : tone === 'warn'
        ? 'bg-[linear-gradient(90deg,#b88f2f,#d4a843)]'
        : tone === 'danger'
          ? 'bg-[linear-gradient(90deg,#c25a5a,#e07070)]'
          : 'bg-[linear-gradient(90deg,#c15f3c,#d47a5a)]';
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
      className={cx('h-2 w-full overflow-hidden rounded-full bg-[rgba(250,249,245,0.08)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]', className)}
    >
      <div className={cx('h-full rounded-full', fill)} style={{ width: `${pct}%` }} />
    </div>
  );
}

type NoticeTone = 'info' | 'ok' | 'warn' | 'danger';
const NOTICE_TONE: Record<NoticeTone, string> = {
  info: 'border-[rgba(250,249,245,0.09)] bg-[rgba(250,249,245,0.04)]',
  ok: 'border-[rgba(122,192,144,0.26)] bg-[rgba(122,192,144,0.07)]',
  warn: 'border-[rgba(212,168,67,0.28)] bg-[rgba(212,168,67,0.08)]',
  danger: 'border-[rgba(224,112,112,0.28)] bg-[rgba(224,112,112,0.08)]',
};
const NOTICE_ICON: Record<NoticeTone, string> = {
  info: 'bg-[rgba(250,249,245,0.07)] text-[#b3b0a8]',
  ok: 'bg-[rgba(122,192,144,0.14)] text-[#7ac090]',
  warn: 'bg-[rgba(212,168,67,0.15)] text-[#d4a843]',
  danger: 'bg-[rgba(224,112,112,0.15)] text-[#e07070]',
};
const NOTICE_ICON_NAME: Record<NoticeTone, IconName> = {
  info: 'info',
  ok: 'check-circle',
  warn: 'warning',
  danger: 'alert-circle',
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
      className={cx('flex flex-wrap items-start gap-3.5 rounded-2xl border px-4 py-3.5', NOTICE_TONE[tone])}
    >
      <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]', NOTICE_ICON[tone])}>
        <Icon name={NOTICE_ICON_NAME[tone]} className="h-[18px] w-[18px]" />
      </span>
      <div className="min-w-0 flex-1 basis-[220px] pt-0.5 text-[13px] leading-relaxed text-[#e8e4dc]">
        {title && <p className="text-[14px] font-medium text-[#faf9f5]">{title}</p>}
        {children && <div className={cx(Boolean(title) && 'mt-0.5 text-[#a09d96]')}>{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon = 'inbox',
  compact = false,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
  compact?: boolean;
}) {
  return (
    <div className={cx('flex flex-col items-center px-6 text-center', compact ? 'py-8' : 'py-12')}>
      <IconTile name={icon} size="lg" />
      <p className="mt-4 font-display text-[22px] leading-tight tracking-display text-[#f1ede5]">{title}</p>
      {description && <p className="mx-auto mt-2 max-w-[46ch] text-[14px] leading-relaxed text-[#a09d96]">{description}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

/** Skeleton lines while a local command resolves. */
export function LoadingRows({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 rounded-2xl bg-[rgba(250,249,245,0.03)] px-5 py-5">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="h-3.5 animate-pulse rounded-full bg-[rgba(250,249,245,0.07)] motion-reduce:animate-none"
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
  'h-10 rounded-xl border bg-[rgba(14,14,13,0.7)] px-3.5 text-[14px] text-[#faf9f5] placeholder:text-[#6c6a64] shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)] ' +
  'border-[rgba(250,249,245,0.09)] hover:border-[rgba(250,249,245,0.16)] focus:border-[rgba(193,95,60,0.6)] ' +
  'focus-visible:rounded-xl transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50';
export const rowSelectClass = `${rowInputClass} appearance-none cursor-pointer pr-9`;

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'btn-primary [&[aria-busy=true]]:![filter:none]',
  secondary: 'btn-secondary',
  ghost: 'btn-ghost !px-3.5 font-medium',
  danger:
    'border border-[rgba(224,112,112,0.34)] bg-[rgba(224,112,112,0.07)] font-medium text-[#ec8a86] hover:border-[rgba(224,112,112,0.55)] hover:bg-[rgba(224,112,112,0.14)]',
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
        'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl text-[13.5px] transition-colors focus-visible:rounded-xl motion-reduce:transition-none',
        'disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-8 !px-3 !text-[12.5px]' : 'h-10 px-4',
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
        'min-h-[84px] w-full rounded-xl border bg-[rgba(14,14,13,0.7)] px-3.5 py-3 text-[14px] leading-relaxed text-[#faf9f5] placeholder:text-[#6c6a64] shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]',
        'border-[rgba(250,249,245,0.09)] hover:border-[rgba(250,249,245,0.16)] focus:border-[rgba(193,95,60,0.6)] focus-visible:rounded-xl',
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
      <ChevronIcon className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a09d96]" />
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
        className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5] focus-visible:rounded-lg disabled:opacity-50"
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
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:rounded-full motion-reduce:transition-none',
        'disabled:cursor-not-allowed disabled:opacity-50',
        checked
          ? 'border-[rgba(193,95,60,0.9)] bg-[linear-gradient(180deg,#cc6c49,#c15f3c)] shadow-[0_0_14px_-2px_rgba(193,95,60,0.55)]'
          : 'border-[rgba(250,249,245,0.12)] bg-[rgba(250,249,245,0.08)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'inline-block h-[18px] w-[18px] rounded-full shadow-[0_1px_3px_rgba(0,0,0,0.45)] transition-transform motion-reduce:transition-none',
          checked ? 'translate-x-[22px] bg-[#ffffff]' : 'translate-x-[3px] bg-[#c0bdb6]',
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
      className="inline-flex max-w-full rounded-xl border border-[rgba(250,249,245,0.09)] bg-[rgba(14,14,13,0.7)] p-1 shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]"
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
              'h-8 whitespace-nowrap rounded-lg px-3.5 text-[13px] font-medium transition-colors focus-visible:rounded-lg motion-reduce:transition-none',
              'disabled:cursor-not-allowed disabled:opacity-40',
              active
                ? 'bg-[rgba(193,95,60,0.2)] text-[#faf9f5] shadow-[inset_0_0_0_1px_rgba(193,95,60,0.5),0_2px_8px_-2px_rgba(193,95,60,0.35)]'
                : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5]',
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
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;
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
      style={{ background: `linear-gradient(90deg, #c15f3c 0%, #d47a5a ${pct}%, rgba(250,249,245,0.12) ${pct}%)` }}
      className="h-2 w-full cursor-pointer appearance-none rounded-full accent-[#C15F3C] disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-slider-thumb]:h-[18px] [&::-webkit-slider-thumb]:w-[18px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-[#C15F3C] [&::-webkit-slider-thumb]:bg-[#faf9f5] [&::-webkit-slider-thumb]:shadow-[0_2px_8px_rgba(0,0,0,0.5)] [&::-moz-range-thumb]:h-[18px] [&::-moz-range-thumb]:w-[18px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-solid [&::-moz-range-thumb]:border-[#C15F3C] [&::-moz-range-thumb]:bg-[#faf9f5]"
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
      <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-medium text-[#e8e4dc]">
        {label}
      </label>
      {body}
      {error ? (
        <p id={messageId} role="alert" className="mt-1.5 text-[12.5px] text-[#ec8a86]">
          {error}
        </p>
      ) : hint ? (
        <p id={messageId} className="mt-1.5 text-[12.5px] leading-relaxed text-[#a09d96]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

// ─── Tables ─────────────────────────────────────────────────────────────────

export const thClass = 'whitespace-nowrap px-4 py-3 text-left text-[12.5px] font-medium text-[#a09d96]';
export const tdClass = 'px-4 py-3.5 text-[13.5px] text-[#e8e4dc] align-middle';

/** Scrolls horizontally instead of overflowing at narrow widths. */
export function TableShell({ children, caption }: { children: ReactNode; caption?: string }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.25)]">
      <table className="w-full min-w-[560px] border-collapse">
        {caption && <caption className="sr-only">{caption}</caption>}
        {children}
      </table>
    </div>
  );
}

/** Big friendly figures on soft tiles — numbers in display type, label beside. */
export function StatStrip({ items }: { items: Array<{ label: string; value: ReactNode; hint?: string }> }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map((it) => (
        <div
          key={it.label}
          className="flex min-w-0 flex-col rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[linear-gradient(180deg,rgba(250,249,245,0.055)_0%,rgba(250,249,245,0.025)_100%)] px-4 py-4 shadow-[inset_0_1px_0_rgba(250,249,245,0.04)]"
        >
          <dt className="order-2 mt-2 text-[13px] text-[#a09d96]">{it.label}</dt>
          <dd className="order-1 truncate font-display text-[32px] leading-none tabular-nums text-[#faf9f5]">{it.value}</dd>
          {it.hint && <p className="order-3 mt-0.5 text-[12px] text-[#8a877f]">{it.hint}</p>}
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
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-desc"
        className="panel w-full max-w-[440px] !rounded-[22px] p-6 shadow-2xl"
      >
        <div className="flex items-start gap-3.5">
          <IconTile name={tone === 'danger' ? 'warning' : 'info'} tone={tone === 'danger' ? 'danger' : 'coral'} />
          <div className="min-w-0 flex-1">
            <h2 id="confirm-title" className="text-[17px] font-semibold leading-snug text-[#faf9f5]">
              {title}
            </h2>
            <div id="confirm-desc" className="mt-1.5 text-[13.5px] leading-relaxed text-[#a09d96]">
              {description}
            </div>
          </div>
        </div>
        {requireText && (
          <div className="mt-4">
            <label htmlFor="confirm-typed" className="mb-1.5 block text-[13px] text-[#e8e4dc]">
              Type <span className="font-mono text-[#faf9f5]">{requireText}</span> to confirm
            </label>
            <TextInput id="confirm-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
        )}
        <div className="mt-6 flex justify-end gap-2">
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
        className="sticky bottom-4 z-10 mt-8 flex items-center gap-2.5 rounded-2xl border border-[rgba(122,192,144,0.28)] bg-[rgba(31,30,27,0.94)] px-4 py-3 text-[13.5px] text-[#7ac090] shadow-[0_18px_40px_-14px_rgba(0,0,0,0.8)] backdrop-blur-md"
        role="status"
        aria-live="polite"
      >
        <CheckIcon className="h-4 w-4" />
        {savedMessage}
      </div>
    );
  }
  return (
    <div className="sticky bottom-4 z-10 mt-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[rgba(193,95,60,0.3)] bg-[rgba(31,30,27,0.94)] px-4 py-3 shadow-[0_18px_40px_-14px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(250,249,245,0.05)] backdrop-blur-md">
      <div role="status" aria-live="polite" className="flex min-w-0 items-center gap-2.5 text-[13.5px] text-[#e8e4dc]">
        <span
          aria-hidden="true"
          className={cx('h-2 w-2 shrink-0 rounded-full', state === 'error' ? 'bg-[#e07070]' : 'bg-[#C15F3C] shadow-[0_0_8px_rgba(193,95,60,0.7)]')}
        />
        {state === 'error' ? (
          <span className="text-[#ec8a86]">Couldn’t save: {error || 'unknown error'}. Check the values and try again.</span>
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
