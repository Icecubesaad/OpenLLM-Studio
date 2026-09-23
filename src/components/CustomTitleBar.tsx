import type { ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../store/appStore';

export interface CustomTitleBarProps {
  center?: ReactNode;
  /** Float over the page content instead of stacking above it, so full-height
   *  sidebars can run to the top of the window (zcode-style). */
  overlay?: boolean;
}

export function CustomTitleBar({ center, overlay = false }: CustomTitleBarProps = {}) {
  const releaseUpdate = useAppStore((state) => state.releaseUpdate);
  const appSidebarOpen = useAppStore((state) => state.appSidebarOpen ?? true);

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
      className={
        overlay
          ? 'absolute top-0 left-0 right-0 z-30 h-10 flex items-center justify-between px-3 select-none'
          : 'h-10 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.07)] flex items-center justify-between px-3 select-none'
      }
    >
      {/* Left: logo doubles as the sidebar toggle. Non-interactive children
          get pointer-events-none so clicks pass through to the drag region. */}
      <div className="flex items-center gap-3 pointer-events-none">
        <button
          type="button"
          onClick={() => useAppStore.getState().toggleAppSidebar()}
          title={appSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
          aria-label={appSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
          className="group/logo rounded-lg p-0.5 hover:bg-[rgba(250,249,245,0.08)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] pointer-events-auto"
        >
          <img
            src="/logo.png"
            alt="OpenLLM Studio"
            className="w-7 h-7 rounded-full object-contain pointer-events-none group-hover/logo:hidden"
          />
          {/* zcode behavior: hovering the logo reveals the sidebar toggle */}
          <svg
            className="hidden group-hover/logo:block w-6 h-6 text-[#e8e4dc] pointer-events-none"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
          >
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path strokeLinecap="round" d={appSidebarOpen ? 'M9 4v16' : 'M15 4v16'} />
          </svg>
        </button>
      </div>

      {center !== undefined ? (
        <div className="flex-1 flex items-center justify-center gap-2 min-w-0 px-4 pointer-events-none [&>*]:pointer-events-auto">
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

      {/* Window controls — standard three-dot style */}
      <div className="flex items-center gap-1.5 pl-3">
        <button
          onClick={handleMinimize}
          className="w-3 h-3 rounded-full bg-[#8a8a8a] hover:bg-[#d4a843] transition-colors"
          aria-label="Minimize"
        />
        <button
          onClick={handleMaximize}
          className="w-3 h-3 rounded-full bg-[#8a8a8a] hover:bg-[#5a9a6e] transition-colors"
          aria-label="Maximize"
        />
        <button
          onClick={handleClose}
          className="w-3 h-3 rounded-full bg-[#8a8a8a] hover:bg-[#c64545] transition-colors"
          aria-label="Close"
        />
      </div>
    </div>
  );
}
