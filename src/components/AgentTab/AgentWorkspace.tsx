import React from 'react';

interface AgentWorkspaceProps {
  children: React.ReactNode;
}

/** Conversation column: a readable measure, centred in the available width. */
export function AgentWorkspace({ children }: AgentWorkspaceProps) {
  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#0b1118] overflow-hidden h-full">
      <div className="flex-1 min-w-0 min-h-0 h-full flex flex-col">
        <div className="max-w-[800px] w-full mx-auto min-w-0 min-h-0 flex-1 flex flex-col relative">
          {children}
        </div>
      </div>
    </div>
  );
}
