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
      className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] ${
        pressed
          ? 'bg-[#1c2733] text-[#eef3f8]'
          : 'text-[#627181] hover:bg-[rgba(214,228,243,0.06)] hover:text-[#d6dfe9]'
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
      className="flex h-12 shrink-0 items-center gap-3 border-b border-[rgba(214,228,243,0.07)] bg-[#0b1118] px-4"
      data-testid="agent-header"
    >
      {hasTitle ? (
        <>
          <AgentIdentity status={status} />
          <div className="flex min-w-0 items-baseline gap-3">
            <h1 className="min-w-0 truncate text-[13px] font-medium text-[#eef3f8]" title={title}>
              {title}
            </h1>
            <span className="hidden shrink-0 items-center gap-1 font-mono text-[11px] text-[#627181] md:inline-flex" title={projectName}>
              {projectName}
            </span>
            {branchName && (
              <span className="hidden shrink-0 items-center gap-1 font-mono text-[11px] text-[#627181] md:inline-flex" title={`Branch ${branchName}`}>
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
        <span className="truncate font-mono text-[11px] text-[#627181]">{projectName}</span>
      )}

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {statusLabel && (
          <span
            data-testid="agent-phase-indicator"
            role="status"
            className={`flex items-center gap-1.5 text-[12px] ${status === 'error' ? 'text-[#e07070]' : 'text-[#8d9cac]'}`}
          >
            {statusLabel}
          </span>
        )}
        <div className="flex items-center gap-0.5">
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
