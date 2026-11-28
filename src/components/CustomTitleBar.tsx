import type { ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAppStore } from '../store/appStore';
import { BrandMark } from './brand/BrandMark';
import { COMMAND_PALETTE_OPEN_EVENT } from './CommandPalette';

export interface CustomTitleBarProps {
  center?: ReactNode;
  /** Float over the page content instead of stacking above it, so full-height
   *  sidebars can run to the top of the window. */
  overlay?: boolean;
  /** Pages without a collapsible rail (the home screen) show a plain mark. */
  sidebarToggle?: boolean;
}

function UpdateNotice() {
  const releaseUpdate = useAppStore((state) => state.releaseUpdate);
  if (!releaseUpdate) return null;
  return (
    <button
      type="button"
      onClick={() => window.open(releaseUpdate.downloadUrl, '_blank', 'noopener,noreferrer')}
      className="text-[12px] text-ink-muted underline-offset-4 transition-colors hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
    >
      Update {releaseUpdate.latestVersion} available
    </button>
  );
}

function SearchAffordance() {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(COMMAND_PALETTE_OPEN_EVENT))}
      aria-label="Search"
      title="Search (Ctrl K)"
      className="pointer-events-auto flex h-7 min-w-0 max-w-[220px] items-center gap-2 rounded-md border border-canvas-hairline bg-canvas-raised px-2 text-ink-muted transition-colors hover:border-canvas-hairline-strong hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
    >
      <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.3-4.3" />
      </svg>
      <span className="truncate text-[11.5px]">Search</span>
      <kbd className="ml-auto shrink-0 rounded border border-canvas-hairline px-1 py-0.5 font-mono text-[10px] leading-none">⌘K</kbd>
    </button>
  );
}

function WindowButton({
  label,
  path,
  onClick,
}: {
  label: string;
  path: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-8 w-8 items-center justify-center text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
    >
      <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" aria-hidden="true">
        <path d={path} />
      </svg>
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
          : 'h-10 shrink-0 border-b border-hairline bg-canvas-surface flex items-center justify-between px-3 select-none'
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
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-canvas-elevated hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral pointer-events-auto"
          >
            <BrandMark size={20} className="pointer-events-none" />
          </button>
        ) : (
          <span className="flex h-7 w-7 items-center justify-center">
            <BrandMark size={20} />
          </span>
        )}
        {!overlay && <span className="text-[12.5px] font-medium text-ink-muted">OpenLLM Studio</span>}
      </div>

      {center !== undefined ? (
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 px-4 pointer-events-none [&>*]:pointer-events-auto">
          {center}
          <UpdateNotice />
        </div>
      ) : (
        <div className="pointer-events-none flex flex-1 items-center justify-end px-3 [&>*]:pointer-events-auto">{releaseUpdate && <UpdateNotice />}</div>
      )}

      <div className="flex min-w-0 items-center gap-2 pl-1">
        <SearchAffordance />
        <WindowButton label="Minimize" path="M3 8h10" onClick={handleMinimize} />
        <WindowButton label="Maximize" path="M3.75 3.75h8.5v8.5h-8.5z" onClick={handleMaximize} />
        <WindowButton label="Close" path="M4 4l8 8M12 4l-8 8" onClick={handleClose} />
      </div>
    </div>
  );
}
