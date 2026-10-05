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
    <div className="relative flex h-full flex-col overflow-hidden bg-[#141413]">
      {/* Nothing else on screen can move or close the window while we wait. */}
      <CustomTitleBar sidebarToggle={false} overlay />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[40%] h-[560px] w-[560px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(193,95,60,0.2),rgba(193,95,60,0.06)_55%,transparent)]"
      />
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-12">
        <div className="flex w-full max-w-[440px] flex-col items-center text-center">
          <BrandMark size={72} spinning={!error} />
          <p className="mt-6 font-display text-[32px] leading-none text-[#faf9f5]">OpenLLM Studio</p>
          <p
            className={`mt-4 inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-[13px] ${
              error
                ? 'border-[rgba(224,112,112,0.28)] bg-[rgba(224,112,112,0.1)] text-[#f0b4b4]'
                : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.045)] text-[#c0bdb6]'
            }`}
            role="status"
            aria-live="polite"
          >
            {status}
          </p>
          {error && (
            <p
              role="alert"
              className="mt-5 max-w-full break-words rounded-2xl border border-[rgba(224,112,112,0.22)] bg-[rgba(224,112,112,0.07)] px-4 py-3 text-[13px] leading-relaxed text-[#f0c4c4]"
            >
              {error}
            </p>
          )}
          {actions && <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">{actions}</div>}
          {details && (
            <details className="group mt-7 w-full text-left">
              <summary className="mx-auto flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] [&::-webkit-details-marker]:hidden">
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
              <div className="panel-quiet mt-2 px-4 py-3.5 font-mono text-[12px] leading-relaxed tabular-nums text-[#a09d96]">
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
      className={`${variant === 'primary' ? 'btn-primary' : 'btn-secondary'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D47A5A]`}
    >
      {children}
    </button>
  );
}
