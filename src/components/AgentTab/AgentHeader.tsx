import type { ReactNode } from 'react';
import { AgentIdentity, type AgentStatus } from './AgentIdentity';
import { Button } from '../ui/button';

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
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClick}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      className={`rounded-md ${
        pressed
          ? 'bg-canvas-elevated text-ink'
          : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
      }`}
    >
      {children}
    </Button>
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
      className="relative z-10 flex h-14 shrink-0 items-center gap-3 border-b border-canvas-hairline bg-canvas-surface px-5"
      data-testid="agent-header"
    >
      {hasTitle ? (
        <>
          <AgentIdentity status={status} />
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="min-w-0 truncate text-[15px] font-semibold text-ink" title={title}>
              {title}
            </h1>
            <span
              className="hidden shrink-0 border-l border-canvas-hairline pl-3 font-mono text-[12px] text-ink-muted md:inline"
              title={projectName}
            >
              {projectName}
            </span>
            {branchName && (
              <span
                className="hidden shrink-0 items-center gap-1.5 border-l border-canvas-hairline pl-3 font-mono text-[12px] text-ink-muted md:inline-flex"
                title={`Branch ${branchName}`}
              >
                <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.7} aria-hidden="true">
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
        <span className="min-w-0 truncate font-mono text-[13px] text-ink-muted">{projectName}</span>
      )}

      <div className="ml-auto flex shrink-0 items-center gap-3">
        {statusLabel && (
          <span
            data-testid="agent-phase-indicator"
            role="status"
            className={`text-[12.5px] ${status === 'error' ? 'font-medium text-ink' : 'text-ink-muted'}`}
          >
            {statusLabel}
          </span>
        )}
        <div className="flex items-center gap-0.5 border-l border-canvas-hairline pl-2">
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
