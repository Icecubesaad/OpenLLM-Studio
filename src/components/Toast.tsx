import { useEffect, useRef, useState } from 'react';

export type ToastType = 'success' | 'error' | 'info';

interface ToastProps {
  message: string;
  type: ToastType;
  onClose: () => void;
  /** Milliseconds before auto-dismiss. Errors stay longer so they can be read. */
  duration?: number;
}

const DEFAULT_DURATION: Record<ToastType, number> = { success: 3500, info: 4000, error: 7000 };

const STYLE: Record<ToastType, { icon: string; edge: string; path: string }> = {
  success: { icon: 'text-signal', edge: 'border-canvas-hairline-strong', path: 'M5 13l4 4L19 7' },
  error: { icon: 'text-coral-soft', edge: 'border-coral-soft/35', path: 'M12 8v5m0 3.5h.01M12 3.5l9 16H3l9-16Z' },
  info: { icon: 'text-coral', edge: 'border-coral/30', path: 'M12 11v5m0-8.5h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
};

export function Toast({ message, type, onClose, duration }: ToastProps) {
  const [paused, setPaused] = useState(false);
  // Parents pass a fresh onClose every render; keep the timer independent of it.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const ms = duration ?? DEFAULT_DURATION[type];

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onCloseRef.current(), ms);
    return () => window.clearTimeout(timer);
  }, [ms, paused]);

  const s = STYLE[type];

  return (
    <div
      role={type === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`flex min-w-[280px] max-w-md items-start gap-3 rounded-[10px] border bg-canvas-surface py-3 pl-4 pr-2 text-ink-soft shadow-glow-sm animate-slide-in ${s.edge}`}
    >
      <svg className={`mt-0.5 h-[18px] w-[18px] shrink-0 ${s.icon}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={s.path} />
      </svg>
      <p className="min-w-0 flex-1 break-words text-[13px] leading-relaxed">{message}</p>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-canvas-hairline hover:text-ink-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
      >
        <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}
