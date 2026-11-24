import type { ReactNode } from 'react';
import { BrandMark } from './BrandMark';
import { CustomTitleBar } from '../CustomTitleBar';

interface BootScreenProps {
  /** One calm line describing what is happening right now. */
  status: string;
  /** Plain-language failure; shown in place of the spinner state. */
  error?: string | null;
  /** Retry / continue buttons. */
  actions?: ReactNode;
  /** Diagnostics tucked behind a collapsible "Details" row. */
  details?: ReactNode;
}

export function BootScreen({ status, error, actions, details }: BootScreenProps) {
  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-canvas">
      {/* Nothing else on screen can move or close the window while we wait. */}
      <CustomTitleBar sidebarToggle={false} overlay />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[40%] h-[560px] w-[560px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-canvas-surface"
      />
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-12">
        <div className="flex w-full max-w-[440px] flex-col items-center text-center">
          <BrandMark size={72} spinning={!error} />
          <p className="mt-6 font-display text-[32px] leading-none text-ink">OpenLLM Studio</p>
          <p
            className={`mt-4 inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-[13px] ${
              error
                ? 'border-hairline-coral bg-accent-crail-tint text-coral-soft'
                : 'border-canvas-hairline bg-canvas-hairline text-ink-dim'
            }`}
            role="status"
            aria-live="polite"
          >
            {status}
          </p>
          {error && (
            <p
              role="alert"
              className="mt-5 max-w-full break-words rounded-2xl border border-hairline-coral bg-accent-crail-tint px-4 py-3 text-[13px] leading-relaxed text-coral-soft"
            >
              {error}
            </p>
          )}
          {actions && <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">{actions}</div>}
          {details && (
            <details className="group mt-7 w-full text-left">
              <summary className="mx-auto flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium text-ink-muted transition-colors hover:bg-canvas-hairline hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral [&::-webkit-details-marker]:hidden">
                Details
                <svg
                  className="h-3 w-3 transition-transform group-open:rotate-180"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden="true"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <div className="panel-quiet mt-2 px-4 py-3.5 font-mono text-[12px] leading-relaxed tabular-nums text-ink-muted">
                {details}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

export function BootButton({
  children,
  onClick,
  variant = 'secondary',
}: {
  children: ReactNode;
  onClick: () => void;
  variant?: 'primary' | 'secondary';
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${variant === 'primary' ? 'btn-primary' : 'btn-secondary'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral-soft`}
    >
      {children}
    </button>
  );
}
