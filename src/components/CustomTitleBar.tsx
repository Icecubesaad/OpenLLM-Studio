import type { ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../store/appStore';

export interface CustomTitleBarProps {
  center?: ReactNode;
}

export function CustomTitleBar({ center }: CustomTitleBarProps = {}) {
  const releaseUpdate = useAppStore((state) => state.releaseUpdate);

  const handleMinimize = () => {
    getCurrentWindow().minimize();
  };

  const handleMaximize = () => {
    getCurrentWindow().toggleMaximize();
  };

  const handleClose = () => {
    getCurrentWindow().close();
  };

  return (
    <div
      data-tauri-drag-region
      className="h-10 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.07)] flex items-center justify-between px-4 select-none"
    >
      {/* Logo and title */}
      <div className="flex items-center gap-2.5">
        <img src="/logo.png" alt="OpenLLM Studio" className="w-10 h-10 rounded-md object-contain" />
        <span className="text-[#faf9f5] font-medium text-[13px] tracking-tight">OpenLLM Studio</span>
      </div>

      {center !== undefined ? (
        <div className="flex-1 flex items-center justify-center gap-2 min-w-0 px-4">
          {center}
          {releaseUpdate && (
            <button
              onClick={() => window.open(releaseUpdate.downloadUrl, '_blank', 'noopener,noreferrer')}
              className="rounded-full border border-[#C15F3C]/40 bg-[#1F1612] px-3 py-1 text-[11px] font-medium text-[#F0C1B0] transition-colors duration-200 ease-editorial hover:border-[#C15F3C] hover:text-white hover:shadow-glow-sm"
            >
              Update {releaseUpdate.latestVersion} Available
            </button>
          )}
        </div>
      ) : (
        releaseUpdate && (
          <button
            onClick={() => window.open(releaseUpdate.downloadUrl, '_blank', 'noopener,noreferrer')}
            className="rounded-full border border-[#C15F3C]/40 bg-[#1F1612] px-3 py-1 text-[11px] font-medium text-[#F0C1B0] transition-colors duration-200 ease-editorial hover:border-[#C15F3C] hover:text-white hover:shadow-glow-sm"
          >
            Update {releaseUpdate.latestVersion} Available
          </button>
        )
      )}

      {/* Window controls */}
      <div className="flex items-center gap-0.5">
        <button
          onClick={handleMinimize}
          className="w-10 h-8 flex items-center justify-center hover:bg-[#1f1e1b] rounded-md transition-colors duration-150"
          aria-label="Minimize"
        >
          <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
          </svg>
        </button>
        
        <button
          onClick={handleMaximize}
          className="w-10 h-8 flex items-center justify-center hover:bg-[#1f1e1b] rounded-md transition-colors duration-150"
          aria-label="Maximize"
        >
          <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
          </svg>
        </button>
        
        <button
          onClick={handleClose}
          className="w-10 h-8 flex items-center justify-center hover:bg-[#c64545] rounded-md transition-colors duration-150 group"
          aria-label="Close"
        >
          <svg className="w-3.5 h-3.5 text-[#a09d96] group-hover:text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
