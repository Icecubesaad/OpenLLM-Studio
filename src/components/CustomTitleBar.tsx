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
      className="chip chip-coral px-3 py-1 text-[12px] transition-colors hover:border-[#C15F3C] hover:bg-[#C15F3C]/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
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
      className="group/win flex h-7 w-7 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
    >
      <span className={`h-3 w-3 rounded-full bg-[#6c6a64] shadow-[inset_0_1px_0_rgba(250,249,245,0.18)] transition-colors ${hoverClass}`} />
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
          : 'h-10 shrink-0 bg-[linear-gradient(180deg,#1e1d1b_0%,#181816_100%)] shadow-[0_1px_0_rgba(250,249,245,0.06)] flex items-center justify-between px-3 select-none'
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
            className="group/logo flex h-8 w-8 items-center justify-center rounded-xl transition-colors hover:bg-[rgba(250,249,245,0.08)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] pointer-events-auto"
          >
            <span className="pointer-events-none group-hover/logo:hidden group-focus-visible/logo:hidden">
              <BrandMark size={20} />
            </span>
            <svg
              className="pointer-events-none hidden h-5 w-5 text-[#e8e4dc] group-hover/logo:block group-focus-visible/logo:block"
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
        {!overlay && <span className="text-[12.5px] font-medium text-[#a09d96]">OpenLLM Studio</span>}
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
        <WindowButton label="Minimize" hoverClass="group-hover/win:bg-[#d4a843]" onClick={handleMinimize} />
        <WindowButton label="Maximize" hoverClass="group-hover/win:bg-[#7ac090]" onClick={handleMaximize} />
        <WindowButton label="Close" hoverClass="group-hover/win:bg-[#E07070]" onClick={handleClose} />
      </div>
    </div>
  );
}
