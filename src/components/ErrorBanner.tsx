interface ErrorBannerProps {
  message: string;
  onDismiss?: () => void;
  onRetry?: () => void;
}

export function ErrorBanner({ message, onDismiss, onRetry }: ErrorBannerProps) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-[10px] border border-[#e07070]/30 bg-[#e07070]/[0.07] px-4 py-3">
      <svg className="mt-0.5 h-[18px] w-[18px] shrink-0 text-[#e07070]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 8v5m0 3.5h.01M12 3.5l9 16H3l9-16Z" />
      </svg>
      <p className="min-w-0 flex-1 break-words text-[13px] leading-relaxed text-[#eef3f8]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-md border border-[rgba(214,228,243,0.18)] px-3 py-1 text-[13px] font-medium text-[#eef3f8] transition-colors hover:bg-[rgba(214,228,243,0.07)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          Try again
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#8d9cac] transition-colors hover:bg-[rgba(214,228,243,0.07)] hover:text-[#eef3f8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}
