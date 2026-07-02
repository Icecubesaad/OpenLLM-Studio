import React from 'react';

interface AgentTopBarProps {
  workspaceRoot: string | null;
  threadTitle?: string | null;
  onToggleTerminal?: () => void;
  onToggleMcp?: () => void;
  onOpenSettings?: () => void;
}

export function AgentTopBar({
  workspaceRoot,
  threadTitle,
  onToggleTerminal,
  onToggleMcp,
  onOpenSettings,
}: AgentTopBarProps) {
  const projectName = workspaceRoot
    ? workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workspaceRoot
    : 'No project';

  return (
    <div className="h-11 flex-shrink-0 flex items-center justify-between px-4 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.06)]">
      <div className="flex items-center gap-3 min-w-0">
        <span className="text-[13px] font-medium text-[#faf9f5] truncate">
          {threadTitle || 'New chat'}
        </span>
        {workspaceRoot && (
          <>
            <span className="text-[#4a4a48]">/</span>
            <span className="text-[11px] text-[#6c6a64] truncate max-w-[240px]" title={workspaceRoot}>
              {projectName}
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-1">
        {onToggleTerminal && (
          <button
            onClick={onToggleTerminal}
            className="p-2 rounded-lg text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320] transition-colors"
            title="Toggle terminal"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} viewBox="0 0 24 24">
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <path d="M6 8l4 4-4 4" />
              <path d="M12 16h6" />
            </svg>
          </button>
        )}
        {onToggleMcp && (
          <button
            onClick={onToggleMcp}
            className="p-2 rounded-lg text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320] transition-colors"
            title="MCP servers"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} viewBox="0 0 24 24">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
          </button>
        )}
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="p-2 rounded-lg text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320] transition-colors"
            title="Settings"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
