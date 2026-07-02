import React from 'react';

interface AgentWorkspaceProps {
  children: React.ReactNode;
}

export function AgentWorkspace({ children }: AgentWorkspaceProps) {
  return (
    <div className="flex-1 flex flex-col min-w-0 bg-[#141413] overflow-hidden">
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[900px] mx-auto px-6 py-8">
          {children}
        </div>
      </div>
    </div>
  );
}
