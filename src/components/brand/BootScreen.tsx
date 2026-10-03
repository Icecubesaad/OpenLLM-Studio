import type { ReactNode } from 'react';
import { BrandMark } from './BrandMark';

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
    <div className="flex h-full items-center justify-center bg-[#0b1118] px-6">
      <div className="flex w-full max-w-[420px] flex-col items-center text-center">
        <BrandMark size={44} spinning={!error} />
        <p className="mt-5 font-display text-[20px] text-[#eef3f8]">OpenLLM Studio</p>
        <p className="mt-2 text-[13px] text-[#8d9cac]" role="status" aria-live="polite">
          {status}
        </p>
        {error && (
          <p role="alert" className="mt-4 max-w-full break-words text-[13px] leading-relaxed text-[#e07070]">
            {error}
          </p>
        )}
        {actions && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
        {details && (
          <details className="group mt-6 w-full text-left">
            <summary className="mx-auto flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium text-[#627181] transition-colors hover:text-[#8d9cac] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] [&::-webkit-details-marker]:hidden">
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
            <div className="mt-2 rounded-[10px] border border-[rgba(214,228,243,0.07)] bg-[#070b10] px-3 py-2.5 font-mono text-[11px] leading-relaxed tabular-nums text-[#8d9cac]">
              {details}
            </div>
          </details>
        )}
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
      className={
        variant === 'primary'
          ? 'rounded-[10px] bg-[#f7a41d] px-3.5 py-2 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]'
          : 'rounded-[10px] border border-[rgba(214,228,243,0.12)] bg-[#151e27] px-3.5 py-2 text-[13px] text-[#d6dfe9] transition-colors hover:bg-[#1c2733] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f7a41d]'
      }
    >
      {children}
    </button>
  );
}
