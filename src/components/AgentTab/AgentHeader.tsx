import type { ReactNode } from 'react';
import { AgentIdentity, type AgentStatus } from './AgentIdentity';

interface AgentHeaderProps {
  title?: string;
  projectName: string;
  branchName?: string | null;
  status: AgentStatus;
  /** Plain-language label for what the agent is doing right now. */
  statusLabel?: string;
  showTerminal: boolean;
  onToggleTerminal: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}

function HeaderToggle({
  pressed,
  label,
  onClick,
  children,
}: {
  pressed: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
        pressed
          ? 'bg-[rgba(193,95,60,0.15)] text-[#D47A5A]'
          : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5]'
      }`}
    >
      {children}
    </button>
  );
}

export function AgentHeader({
  title,
  projectName,
  branchName,
  status,
  statusLabel,
  showTerminal,
  onToggleTerminal,
  inspectorOpen,
  onToggleInspector,
}: AgentHeaderProps) {
  const hasTitle = Boolean(title);
  return (
    <header
      className="relative z-10 flex h-14 shrink-0 items-center gap-3 border-b border-[rgba(250,249,245,0.06)] bg-[linear-gradient(180deg,#1a1a18_0%,#161615_100%)] px-5 shadow-[0_8px_24px_-16px_rgba(0,0,0,0.6)]"
      data-testid="agent-header"
    >
      {hasTitle ? (
        <>
          <AgentIdentity status={status} />
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="min-w-0 truncate text-[15px] font-semibold text-[#faf9f5]" title={title}>
              {title}
            </h1>
            <span className="chip hidden shrink-0 !font-mono !text-[11.5px] md:inline-flex" title={projectName}>
              {projectName}
            </span>
            {branchName && (
              <span className="chip hidden shrink-0 !font-mono !text-[11.5px] md:inline-flex" title={`Branch ${branchName}`}>
                <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} aria-hidden="true">
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
                </svg>
                {branchName}
              </span>
            )}
          </div>
        </>
      ) : (
        <span className="chip min-w-0 truncate !font-mono !text-[12px]">{projectName}</span>
      )}

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {statusLabel && (
          <span
            data-testid="agent-phase-indicator"
            role="status"
            className={`flex items-center gap-2 rounded-full px-3 py-1 text-[12.5px] font-medium ${
              status === 'error'
                ? 'bg-[rgba(224,112,112,0.12)] text-[#e07070]'
                : 'bg-[rgba(193,95,60,0.13)] text-[#f0c1b0]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${status === 'error' ? 'bg-[#e07070]' : 'bg-[#D47A5A] motion-safe:animate-pulse'}`}
            />
            {statusLabel}
          </span>
        )}
        <div className="flex items-center gap-1">
          <HeaderToggle pressed={showTerminal} label="Toggle terminal" onClick={onToggleTerminal}>
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 7l4 4-4 4M12 17h7" />
            </svg>
          </HeaderToggle>
          <HeaderToggle pressed={inspectorOpen} label="Toggle inspector" onClick={onToggleInspector}>
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 3v18" />
            </svg>
          </HeaderToggle>
        </div>
      </div>
    </header>
  );
}
