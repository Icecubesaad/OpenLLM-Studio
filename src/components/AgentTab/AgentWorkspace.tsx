import React from 'react';

interface AgentWorkspaceProps {
  children: React.ReactNode;
}

/** Conversation column: a readable measure, centred in the available width. */
export function AgentWorkspace({ children }: AgentWorkspaceProps) {
  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[radial-gradient(70%_40%_at_50%_0%,rgba(193,95,60,0.07),transparent),#141413] overflow-hidden h-full">
      <div className="flex-1 min-w-0 min-h-0 h-full flex flex-col">
        <div className="max-w-[820px] w-full mx-auto min-w-0 min-h-0 flex-1 flex flex-col relative">
          {children}
        </div>
      </div>
    </div>
  );
}
