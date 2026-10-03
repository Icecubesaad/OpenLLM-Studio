import type { ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../store/appStore';
import { BrandMark } from './brand/BrandMark';

export interface CustomTitleBarProps {
  center?: ReactNode;
  /** Float over the page content instead of stacking above it, so full-height
   *  sidebars can run to the top of the window. */
  overlay?: boolean;
  /** Pages without a collapsible rail (the home screen) show a plain mark. */
  sidebarToggle?: boolean;
}

function UpdatePill() {
  const releaseUpdate = useAppStore((state) => state.releaseUpdate);
  if (!releaseUpdate) return null;
  return (
    <button
      type="button"
      onClick={() => window.open(releaseUpdate.downloadUrl, '_blank', 'noopener,noreferrer')}
      className="rounded-full border border-[#f7a41d]/40 bg-[#f7a41d]/10 px-3 py-1 text-[12px] font-medium text-[#ffc15e] transition-colors hover:border-[#f7a41d] hover:bg-[#f7a41d]/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
    >
      Update {releaseUpdate.latestVersion} available
    </button>
  );
}

function WindowButton({
  label,
  hoverClass,
  onClick,
}: {
  label: string;
  hoverClass: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="group/win flex h-6 w-6 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
    >
      <span className={`h-3 w-3 rounded-full bg-[#7f8fa0] transition-colors ${hoverClass}`} />
    </button>
  );
}

export function CustomTitleBar({ center, overlay = false, sidebarToggle = true }: CustomTitleBarProps = {}) {
  const releaseUpdate = useAppStore((state) => state.releaseUpdate);
  const appSidebarOpen = useAppStore((state) => state.appSidebarOpen ?? true);

  const handleMinimize = () => void getCurrentWindow().minimize();
  const handleMaximize = () => void getCurrentWindow().toggleMaximize();
  const handleClose = () => void getCurrentWindow().close();

  return (
    <div
      data-tauri-drag-region
      className={
        overlay
          ? 'absolute top-0 left-0 right-0 z-30 h-10 flex items-center justify-between px-3 select-none'
          : 'h-10 shrink-0 bg-[#101820] border-b border-[rgba(214,228,243,0.07)] flex items-center justify-between px-3 select-none'
      }
    >
      {/* Non-interactive children get pointer-events-none so clicks pass
          through to the drag region. */}
      <div className="flex items-center gap-2.5 pointer-events-none">
        {sidebarToggle ? (
          <button
            type="button"
            onClick={() => useAppStore.getState().toggleAppSidebar()}
            title={appSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
            aria-label={appSidebarOpen ? 'Close sidebar' : 'Open sidebar'}
            aria-pressed={appSidebarOpen}
            className="group/logo flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-[rgba(214,228,243,0.08)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] pointer-events-auto"
          >
            <span className="pointer-events-none group-hover/logo:hidden group-focus-visible/logo:hidden">
              <BrandMark size={20} />
            </span>
            <svg
              className="pointer-events-none hidden h-5 w-5 text-[#d6dfe9] group-hover/logo:block group-focus-visible/logo:block"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path strokeLinecap="round" d={appSidebarOpen ? 'M9 4v16' : 'M15 4v16'} />
            </svg>
          </button>
        ) : (
          <span className="flex h-7 w-7 items-center justify-center">
            <BrandMark size={20} />
          </span>
        )}
        {!overlay && <span className="text-[12px] font-medium text-[#627181]">OpenLLM Studio</span>}
      </div>

      {center !== undefined ? (
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 px-4 pointer-events-none [&>*]:pointer-events-auto">
          {center}
          <UpdatePill />
        </div>
      ) : (
        <div className="pointer-events-none flex flex-1 items-center justify-end px-3 [&>*]:pointer-events-auto">{releaseUpdate && <UpdatePill />}</div>
      )}

      <div className="flex items-center pl-1">
        <WindowButton label="Minimize" hoverClass="group-hover/win:bg-[#e6d25a]" onClick={handleMinimize} />
        <WindowButton label="Maximize" hoverClass="group-hover/win:bg-[#3fb596]" onClick={handleMaximize} />
        <WindowButton label="Close" hoverClass="group-hover/win:bg-[#c64545]" onClick={handleClose} />
      </div>
    </div>
  );
}
