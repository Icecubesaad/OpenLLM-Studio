import React from 'react';
import type { ChatSession } from '../../lib/coding/types';

export type AgentMode = 'plan' | 'build' | 'auto';

interface SessionSidebarProps {
  workspaceRoot: string | null;
  sessions: ChatSession[];
  activeSessionId: string | null;
  agentMode: AgentMode;
  selectedModel: string;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onRenameSession?: (id: string, title: string) => void;
  onDeleteSession?: (id: string) => void;
  onModeChange: (mode: AgentMode) => void;
  onModelChange?: (model: string) => void;
  onOpenProject?: () => void;
  onNewProject?: () => void;
}

function formatSessionTime(date?: Date | string): string {
  if (!date) return '';
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  if (isToday) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function SessionSidebar({
  workspaceRoot,
  sessions,
  activeSessionId,
  agentMode,
  selectedModel,
  onSelectSession,
  onNewSession,
  onRenameSession,
  onDeleteSession,
  onModeChange,
  onModelChange,
  onOpenProject,
  onNewProject,
}: SessionSidebarProps) {
  const projectName = workspaceRoot
    ? workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workspaceRoot
    : 'No project';

  return (
    <div className="w-[260px] flex-shrink-0 flex flex-col h-full bg-[#1a1a18] border-r border-[rgba(250,249,245,0.06)]">
      {/* Project header */}
      <div className="p-4 border-b border-[rgba(250,249,245,0.06)]">
        <div className="flex items-center gap-2 mb-3">
          <svg className="w-4 h-4 text-[#C15F3C]" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} viewBox="0 0 24 24">
            <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.69a1.5 1.5 0 0 1 1.06.44l1.81 1.81a1.5 1.5 0 0 0 1.06.44H19.5A1.5 1.5 0 0 1 21 10.19V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V7.5z" />
          </svg>
          <span className="text-[13px] font-medium text-[#faf9f5] truncate" title={workspaceRoot || undefined}>
            {projectName}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {onOpenProject && (
            <button
              onClick={onOpenProject}
              className="flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md bg-[#252320] text-[#faf9f5] hover:bg-[#2f2d29] transition-colors"
            >
              Open project
            </button>
          )}
          {onNewProject && (
            <button
              onClick={onNewProject}
              className="flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-[rgba(250,249,245,0.10)] text-[#a09d96] hover:text-[#faf9f5] hover:bg-[#252320] transition-colors"
            >
              New project
            </button>
          )}
        </div>
      </div>

      {/* Mode selector */}
      <div className="px-4 py-3 border-b border-[rgba(250,249,245,0.06)]">
        <div className="flex items-center p-1 bg-[#141413] rounded-lg">
          {(['plan', 'build', 'auto'] as AgentMode[]).map((mode) => (
            <button
              key={mode}
              onClick={() => onModeChange(mode)}
              className={`flex-1 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider rounded-md transition-colors ${
                agentMode === mode
                  ? 'bg-[#C15F3C] text-white'
                  : 'text-[#6c6a64] hover:text-[#faf9f5]'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      {/* Model selector */}
      {onModelChange && (
        <div className="px-4 py-3 border-b border-[rgba(250,249,245,0.06)]">
          <label className="text-[10px] font-semibold text-[#6c6a64] uppercase tracking-wider mb-2 block">
            Model
          </label>
          <div className="flex items-center gap-2 px-2.5 py-1.5 bg-[#141413] rounded-md border border-[rgba(250,249,245,0.08)]">
            <span className="w-2 h-2 rounded-full bg-[#7AC090]" />
            <span className="text-[11px] text-[#faf9f5] truncate flex-1">{selectedModel}</span>
            <svg className="w-3 h-3 text-[#6c6a64]" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </div>
        </div>
      )}

      {/* New chat + sessions */}
      <div className="flex-1 flex flex-col min-h-0">
        <div className="p-4 pb-2">
          <button
            onClick={onNewSession}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-[12px] font-medium rounded-lg bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
              <path d="M12 5v14M5 12h14" />
            </svg>
            New chat
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-3 pb-3">
          {sessions.length === 0 ? (
            <div className="text-[11px] text-[#6c6a64] text-center py-6">
              No chats yet
            </div>
          ) : (
            <div className="space-y-1">
              {sessions.map((session) => {
                const isActive = session.id === activeSessionId;
                return (
                  <div
                    key={session.id}
                    onClick={() => onSelectSession(session.id)}
                    className={`group flex flex-col gap-0.5 px-2.5 py-2 rounded-lg cursor-pointer transition-colors ${
                      isActive
                        ? 'bg-[#252320] border border-[rgba(193,95,60,0.25)]'
                        : 'hover:bg-[#252320]/50 border border-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-[12px] truncate flex-1 ${isActive ? 'text-[#faf9f5]' : 'text-[#a09d96]'}`}>
                        {session.title}
                      </span>
                      <span className="text-[9px] text-[#6c6a64] flex-shrink-0 ml-2">
                        {formatSessionTime(session.updatedAt)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
