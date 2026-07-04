import { memo } from 'react';
import type { ChatSession } from '../../lib/coding/types';
import type { Project } from '../../lib/coding/tauri';

export type AgentMode = 'plan' | 'build' | 'auto';

interface SessionSidebarProps {
  workspaceRoot: string | null;
  sessions: ChatSession[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onOpenProject?: () => void;
  onNewProject?: () => void;
  onOpenPlugins?: () => void;
  projects?: Project[];
  onSelectProject?: (workspaceRoot: string) => void;
}

function formatRelativeTime(date?: Date | string): string {
  if (!date) return '';
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  const diffWeeks = Math.floor(diffDays / 7);
  const diffMonths = Math.floor(diffDays / 30);

  if (diffMins < 1) return 'now';
  if (diffMins < 60) return `${diffMins}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 7) return `${diffDays}d`;
  if (diffMonths < 1) return `${diffWeeks}w`;
  if (diffMonths < 12) return `${diffMonths}mo`;
  return `${Math.floor(diffMonths / 12)}y`;
}



export const SessionSidebar = memo(function SessionSidebar({
  workspaceRoot,
  sessions,
  activeSessionId,
  onSelectSession,
  onNewSession,
  onOpenProject,
  onOpenPlugins,
  projects = [],
  onSelectProject,
}: SessionSidebarProps) {
  const currentProjectName = workspaceRoot
    ? workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workspaceRoot
    : null;

  return (
    <div className="w-[280px] flex-shrink-0 flex flex-col h-full bg-[#1a1a18] border-r border-[rgba(250,249,245,0.06)]">
      {/* Top actions */}
      <div className="flex flex-col py-2 px-3">
        <SidebarRow icon={<PencilIcon />} label="New chat" onClick={onNewSession} />
        <SidebarRow icon={<AtIcon />} label="MCP" onClick={onOpenPlugins} />
      </div>

      <div className="mx-3 h-px bg-[rgba(250,249,245,0.06)]" />

      {/* Projects section */}
      <div className="flex-1 overflow-y-auto px-3 py-3">
        <div className="flex items-center justify-between mb-2 px-2">
          <div className="text-[11px] font-medium text-[#8a8a8a] uppercase tracking-wider">
            Projects
          </div>
          <button
            onClick={onOpenProject}
            className="p-1 rounded hover:bg-[rgba(250,249,245,0.06)] text-[#8a8a8a] hover:text-[#faf9f5] transition-colors"
            title="Add project"
            data-testid="add-project-button"
          >
            <PlusIcon />
          </button>
        </div>
        {projects.length === 0 && !workspaceRoot ? (
          <div className="px-2 py-6 text-center">
            <p className="text-[13px] text-[#8a8a8a] mb-3">No project open</p>
            <button
              onClick={onOpenProject}
              className="px-3 py-1.5 rounded-lg bg-[rgba(250,249,245,0.08)] text-[13px] text-[#faf9f5] hover:bg-[rgba(250,249,245,0.12)] transition-colors"
            >
              Open project
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {projects.map((project) => {
              const isCurrent = project.workspace_root === workspaceRoot;
              return (
                <div key={project.workspace_root}>
                  <button
                    onClick={() => onSelectProject?.(project.workspace_root)}
                    data-testid={`project-${project.workspace_root}`}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                      isCurrent
                        ? 'bg-[rgba(250,249,245,0.08)]'
                        : 'hover:bg-[rgba(250,249,245,0.04)]'
                    }`}
                    title={project.name}
                  >
                    <FolderIcon />
                    <span className="text-[13px] font-semibold text-[#faf9f5] truncate">
                      {project.name}
                    </span>
                  </button>
                  {isCurrent && (
                    <div className="pl-4 space-y-0.5">
                      {sessions.map((thread) => {
                        const isActive = thread.id === activeSessionId;
                        return (
                          <button
                            key={thread.id}
                            onClick={() => onSelectSession(thread.id)}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                              isActive
                                ? 'bg-[rgba(250,249,245,0.08)]'
                                : 'hover:bg-[rgba(250,249,245,0.04)]'
                            }`}
                          >
                            <span
                              className={`text-[12px] truncate flex-1 ${
                                isActive ? 'text-[#faf9f5]' : 'text-[#a09d96]'
                              }`}
                              title={thread.title}
                            >
                              {thread.title}
                            </span>
                            <span className="text-[11px] text-[#8a8a8a] flex-shrink-0">
                              {formatRelativeTime(thread.updatedAt ?? thread.lastActiveAt)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            {workspaceRoot && !projects.some((p) => p.workspace_root === workspaceRoot) && (
              <div key={workspaceRoot}>
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <FolderIcon />
                  <span className="text-[13px] font-semibold text-[#faf9f5] truncate">
                    {currentProjectName}
                  </span>
                </div>
                <div className="pl-4 space-y-0.5">
                  {sessions.map((thread) => {
                    const isActive = thread.id === activeSessionId;
                    return (
                      <button
                        key={thread.id}
                        onClick={() => onSelectSession(thread.id)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                          isActive
                            ? 'bg-[rgba(250,249,245,0.08)]'
                            : 'hover:bg-[rgba(250,249,245,0.04)]'
                        }`}
                      >
                        <span
                          className={`text-[12px] truncate flex-1 ${
                            isActive ? 'text-[#faf9f5]' : 'text-[#a09d96]'
                          }`}
                          title={thread.title}
                        >
                          {thread.title}
                        </span>
                        <span className="text-[11px] text-[#8a8a8a] flex-shrink-0">
                          {formatRelativeTime(thread.updatedAt ?? thread.lastActiveAt)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom spacer to keep projects from crushing the divider */}
      <div className="h-3" />
    </div>
  );
});

function SidebarRow({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-3 px-2 py-1.5 rounded-lg text-left text-[13px] text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5] transition-colors"
    >
      <span className="w-4 h-4 flex items-center justify-center text-[#8a8a8a]">{icon}</span>
      {label}
    </button>
  );
}

function PencilIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
    </svg>
  );
}

function AtIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
      <circle cx="12" cy="12" r="4" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M16 8v5a3 3 0 006 0v-1a10 10 0 10-3.92 7.94" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg className="w-4 h-4 text-[#8a8a8a]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
    </svg>
  );
}
