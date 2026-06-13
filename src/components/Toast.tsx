import { useEffect } from 'react';

export type ToastType = 'success' | 'error' | 'info';

interface ToastProps {
  message: string;
  type: ToastType;
  onClose: () => void;
  duration?: number;
}

export function Toast({ message, type, onClose, duration = 3000 }: ToastProps) {
  useEffect(() => {
    const timer = setTimeout(onClose, duration);
    return () => clearTimeout(timer);
  }, [onClose, duration]);

  const bgColor = {
    success: 'bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc]',
    error: 'bg-[#1a1a18] border border-[#c64545]/30 text-[#e8e4dc]',
    info: 'bg-[#1a1a18] border border-[#C15F3C]/30 text-[#e8e4dc]',
  }[type];

  const iconColor = {
    success: 'text-[#5db872]',
    error: 'text-[#c64545]',
    info: 'text-[#C15F3C]',
  }[type];

  const icon = {
    success: (
      <svg className={`w-5 h-5 ${iconColor}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
      </svg>
    ),
    error: (
      <svg className={`w-5 h-5 ${iconColor}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
      </svg>
    ),
    info: (
      <svg className={`w-5 h-5 ${iconColor}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  }[type];

  return (
    <div className={`${bgColor} px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 min-w-[300px] max-w-md animate-slide-in`}>
      <div className="flex-shrink-0">{icon}</div>
      <p className="flex-1 text-[13.5px] leading-snug">{message}</p>
      <button
        onClick={onClose}
        className="flex-shrink-0 text-[#6c6a64] hover:text-[#e8e4dc] transition-colors"
        aria-label="Close notification"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}
