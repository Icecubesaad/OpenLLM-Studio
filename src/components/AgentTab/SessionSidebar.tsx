import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { ChatSession } from '../../lib/coding/types';
import type { Project } from '../../lib/coding/tauri';
import { normalizeWorkspacePath } from '../../lib/coding/pathCompat';

export type AgentMode = 'plan' | 'build' | 'auto';

interface SessionSidebarProps {
  workspaceRoot: string | null;
  sessions: ChatSession[];
  activeSessionId: string | null;
  onSelectSession: (id: string, root?: string) => void;
  onNewSession: () => void;
  onOpenProject?: () => void;
  onNewProject?: () => void;
  onOpenPlugins?: () => void;
  onBrowseSkills?: () => void;
  projects?: Project[];
  projectSessions?: Map<string, ChatSession[]>;
  onNewSessionInProject?: (workspaceRoot: string) => void;
  /** Rename a session (persisted). Optional — enables the context-menu Rename action. */
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  /** Delete a session (persisted). Optional — enables the context-menu Delete action. */
  onDeleteSession?: (sessionId: string) => Promise<void> | void;
  /** Rename a project (persisted). Optional — enables the project context-menu Rename action. */
  onRenameProject?: (workspaceRoot: string, name: string) => Promise<void> | void;
  /** Delete a project (DB + local). Optional — enables the project context-menu Delete action. */
  onDeleteProject?: (workspaceRoot: string) => Promise<void> | void;
  /** Wipe on-disk agent artifacts (plan.md / .openllm) without removing the project. */
  onResetAgentState?: (workspaceRoot: string) => Promise<void> | void;
  /** True while projects/sessions are being fetched (avoids flashing the
   *  empty "No project open" state before data resolves). */
  isLoadingProjects?: boolean;
  /** PM-09: session id with an in-flight agent run (backgrounded runs). */
  runningSessionId?: string | null;
  /** Stop the agent run (shown on the running session row). */
  onStopRunningSession?: () => void;
}

/** Maximum sessions shown per project before collapsing behind "View all". */
const MAX_SESSIONS_PER_PROJECT = 5;

/** Untitled drafts are stored as "New Chat"; show them as what users call them. */
function threadLabel(title?: string | null): string {
  return !title || title === 'New Chat' ? 'New task' : title;
}

// One canonical normalizer shared with AgentTab and the store — local drift
// between the copies produced duplicate project rows for the same folder.
const normalizeRoot = normalizeWorkspacePath;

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
  onBrowseSkills,
  projects = [],
  projectSessions,
  runningSessionId = null,
  onStopRunningSession,
  onNewSessionInProject,
  onRenameSession,
  onDeleteSession,
  onRenameProject,
  onDeleteProject,
  onResetAgentState,
  isLoadingProjects,
}: SessionSidebarProps) {
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Projects whose session list has been expanded past the top-5 truncation.
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());

  // Inline rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  // Project context-menu state (Rename / Delete project)
  const [projectMenu, setProjectMenu] = useState<{ root: string; x: number; y: number } | null>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const [renamingProject, setRenamingProject] = useState<string | null>(null);
  const [renameProjectValue, setRenameProjectValue] = useState('');

  // Keep the shortcuts shown in the sidebar truthful. These are scoped to the
  // mounted Agent workspace and ignore events another surface already handled.
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'n' && !event.shiftKey) {
        event.preventDefault();
        onNewSession();
      } else if (key === 'k' && !event.shiftKey) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [onNewSession]);

  const toggleProject = useCallback((root: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(root)) {
        next.delete(root);
      } else {
        next.add(root);
      }
      return next;
    });
  }, []);

  const toggleExpandedProject = useCallback((root: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(root)) next.delete(root);
      else next.add(root);
      return next;
    });
  }, []);

  // Close the context menu on outside click / Escape.
  useEffect(() => {
    if (!contextMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [contextMenu]);

  // Close the project menu on outside click / Escape.
  useEffect(() => {
    if (!projectMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setProjectMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProjectMenu(null);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [projectMenu]);

  const openProjectMenu = useCallback((e: React.MouseEvent, root: string) => {
    if (!onRenameProject && !onDeleteProject && !onResetAgentState) return;
    e.preventDefault();
    e.stopPropagation();
    setProjectMenu({ root, x: e.clientX, y: e.clientY });
  }, [onRenameProject, onDeleteProject, onResetAgentState]);

  const startRenameProject = useCallback((root: string, name: string) => {
    setRenamingProject(root);
    setRenameProjectValue(name);
    setProjectMenu(null);
  }, []);

  const commitRenameProject = useCallback(async () => {
    if (!renamingProject) return;
    const root = renamingProject;
    const trimmed = renameProjectValue.trim();
    setRenamingProject(null);
    if (!trimmed) return;
    try {
      await onRenameProject?.(root, trimmed);
    } catch {
      /* parent surfaces toasts if needed */
    }
  }, [renamingProject, renameProjectValue, onRenameProject]);

  const handleDeleteProjectClick = useCallback(async (root: string) => {
    setProjectMenu(null);
    try {
      await onDeleteProject?.(root);
    } catch {
      /* parent surfaces toasts if needed */
    }
  }, [onDeleteProject]);

  const handleResetAgentStateClick = useCallback(async (root: string) => {
    setProjectMenu(null);
    try {
      await onResetAgentState?.(root);
    } catch {
      /* parent surfaces toasts if needed */
    }
  }, [onResetAgentState]);

  const startRename = useCallback((session: ChatSession) => {
    setRenamingId(session.id);
    setRenameValue(session.title);
    setContextMenu(null);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renamingId) return;
    const trimmed = renameValue.trim();
    const sid = renamingId;
    setRenamingId(null);
    if (!trimmed) return;
    try {
      await onRenameSession?.(sid, trimmed);
    } catch {
      /* keep silent; parent surfaces toasts if needed */
    }
  }, [renamingId, renameValue, onRenameSession]);

  const handleDelete = useCallback(async (sessionId: string) => {
    setContextMenu(null);
    try {
      await onDeleteSession?.(sessionId);
    } catch {
      /* keep silent; parent surfaces toasts if needed */
    }
  }, [onDeleteSession]);

  const openContextMenu = useCallback((e: React.MouseEvent, sessionId: string) => {
    if (!onRenameSession && !onDeleteSession) return;
    e.preventDefault();
    setContextMenu({ sessionId, x: e.clientX, y: e.clientY });
  }, [onRenameSession, onDeleteSession]);

  const normalizedWorkspaceRoot = normalizeRoot(workspaceRoot);
  const currentProjectName = normalizedWorkspaceRoot
    ? normalizedWorkspaceRoot.split('/').filter(Boolean).pop() || normalizedWorkspaceRoot
    : null;

  // Filter sessions based on search query
  const filterSessions = (sessionList: ChatSession[]) => {
    if (!searchQuery.trim()) return sessionList;
    const q = searchQuery.toLowerCase();
    return sessionList.filter((s) => (s.title ?? '').toLowerCase().includes(q));
  };

  return (
    <div
      data-testid="session-sidebar"
      className="w-[272px] flex-shrink-0 flex flex-col h-full bg-[linear-gradient(180deg,#1d1c1a_0%,#1a1a18_38%)] border-r border-[rgba(250,249,245,0.07)]"
    >
      {/* Primary actions — quiet rail: New task first, search inline below */}
      <div className="flex flex-col pt-4 pb-2 px-3 gap-1 flex-shrink-0">
        <SidebarRow
          icon={<PlusIcon />}
          label="New task"
          onClick={onNewSession}
          shortcut="Ctrl+N"
          primary
          data-testid="new-session-button"
        />
        <SidebarRow
          icon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 17.25v-.228a4.5 4.5 0 00-.12-1.03l-2.268-9.64a3.375 3.375 0 00-3.285-2.602H7.923a3.375 3.375 0 00-3.285 2.602l-2.268 9.64a4.5 4.5 0 00-.12 1.03v.228m19.5 0a3 3 0 01-3 3H5.25a3 3 0 01-3-3m19.5 0a3 3 0 00-3-3H5.25a3 3 0 00-3 3m16.5-6.75h.008v.008h-.008v-.008zm-3 0h.008v.008h-.008v-.008z" />
            </svg>
          }
          label="MCP servers"
          onClick={onOpenPlugins}
        />
        <SidebarRow
          icon={<SkillsImportIcon />}
          label="Skills"
          onClick={onBrowseSkills || onOpenPlugins}
        />
      </div>

      {/* Search row — borderless; Ctrl+K focuses via the keyboard handler */}
      <div className="px-3 pb-3">
        <div className="flex items-center gap-2.5 rounded-xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.45)] px-3 py-2 shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)] transition-colors hover:border-[rgba(250,249,245,0.14)] focus-within:border-[rgba(193,95,60,0.5)] focus-within:shadow-[0_0_0_3px_rgba(193,95,60,0.14)]">
          <SearchIcon />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter tasks…"
            aria-label="Filter tasks"
            data-testid="session-search-input"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[#e8e4dc] placeholder-[#6c6a64] outline-none"
          />
          <kbd className="shrink-0 rounded-md bg-[rgba(250,249,245,0.06)] px-1.5 py-0.5 font-mono text-[11px] leading-none text-[#a09d96]">Ctrl K</kbd>
        </div>
      </div>

            {/* Projects section */}
      <div className="flex-1 overflow-y-auto px-3 pb-4 pt-1">
        <div className="mb-2 flex items-center justify-between px-2">
          <h2 className="text-[13px] font-semibold text-[#e8e4dc]">Projects</h2>
          <button
            onClick={onOpenProject}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.08)] hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
            title="Open another folder"
            aria-label="Add project"
            data-testid="add-project-button"
          >
            <PlusIcon />
          </button>
        </div>
        {projects.length === 0 && !normalizedWorkspaceRoot ? (
          isLoadingProjects ? (
            <div className="px-2 py-8 text-center">
              <div className="w-6 h-6 mx-auto mb-3 border-2 border-[#C15F3C] border-t-transparent rounded-full motion-safe:animate-spin" />
              <p className="text-[12.5px] text-[#a09d96]">Loading projects…</p>
            </div>
          ) : (
          <div className="panel-quiet mt-1 px-4 py-6 text-center">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[rgba(193,95,60,0.14)] text-[#D47A5A]">
              <FolderIcon className="w-5 h-5 text-[#D47A5A]" />
            </div>
            <p className="mb-1 text-[13px] font-medium text-[#e8e4dc]">No folder open</p>
            <p className="mb-4 text-[12px] leading-relaxed text-[#a09d96]">Pick a project folder to start a task.</p>
            <button
              onClick={onOpenProject}
              data-testid="open-project-button"
              className="btn-primary !px-4 !py-2 !text-[12.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
            >
              Open folder
            </button>
          </div>
          )
        ) : (
          <div className="space-y-2">
            {projects.map((project) => {
              const normalizedProjectRoot = normalizeRoot(project.workspace_root) ?? project.workspace_root;
              const isCurrent = normalizedProjectRoot === normalizedWorkspaceRoot;
              const projSessions = filterSessions(projectSessions?.get(normalizedProjectRoot) || projectSessions?.get(project.workspace_root) || []);
              const isCollapsed = collapsedProjects.has(normalizedProjectRoot);
              return (
                <div key={normalizedProjectRoot}>
                  <div
                    className="relative flex items-center group"
                    onContextMenu={(e) => openProjectMenu(e, normalizedProjectRoot)}
                  >
                    {renamingProject === normalizedProjectRoot ? (
                      <input
                        autoFocus
                        value={renameProjectValue}
                        onChange={(e) => setRenameProjectValue(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={commitRenameProject}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); commitRenameProject(); }
                          if (e.key === 'Escape') { e.preventDefault(); setRenamingProject(null); }
                        }}
                        className="flex-1 min-w-0 rounded-xl border border-[rgba(193,95,60,0.5)] bg-[#0e0e0d] px-3 py-2 text-[13px] font-medium text-[#faf9f5] outline-none shadow-[0_0_0_3px_rgba(193,95,60,0.14)]"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggleProject(normalizedProjectRoot)}
                        data-testid={`project-${normalizedProjectRoot}`}
                        aria-current={isCurrent ? 'true' : undefined}
                        aria-expanded={!isCollapsed}
                        className={`flex-1 flex items-center gap-2.5 px-2.5 py-2 pr-16 rounded-xl min-w-0 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                          isCurrent
                            ? 'bg-[rgba(250,249,245,0.06)] text-[#faf9f5]'
                            : 'hover:bg-[rgba(250,249,245,0.04)]'
                        }`}
                        title={`${project.name} — click to ${isCollapsed ? 'expand' : 'collapse'} tasks`}
                      >
                        <FolderIcon className="w-4 h-4 text-[#a09d96] group-hover:text-[#D47A5A] flex-shrink-0" />
                        <span className="text-[13px] font-medium text-[#faf9f5] truncate">
                          {project.name}
                        </span>
                      </button>
                    )}
                    <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onNewSessionInProject?.(normalizedProjectRoot); }}
                        className="click-scale flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.09)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                        title="Start a task in this project"
                        aria-label="Start a task in this project"
                      >
                        <SmallPlusIcon />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openProjectMenu(e, normalizedProjectRoot); }}
                        className="click-scale flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.09)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                        title="Project options"
                        aria-label="Project options"
                      >
                        <MoreIcon />
                      </button>
                    </div>
                  </div>
                  {!isCollapsed && projSessions.length > 0 && (
                    <SessionList
                      root={normalizedProjectRoot}
                      sessions={projSessions}
                      activeSessionId={activeSessionId}
                      onSelectSession={onSelectSession}
                      onContext={openContextMenu}
                      renamingId={renamingId}
                      renameValue={renameValue}
                      onRenameChange={setRenameValue}
                      onRenameCommit={commitRename}
                      onRenameCancel={() => setRenamingId(null)}
                      isExpanded={expandedProjects.has(normalizedProjectRoot)}
                      onToggleExpanded={() => toggleExpandedProject(normalizedProjectRoot)}
                      searching={!!searchQuery.trim()}
                      runningSessionId={runningSessionId}
                      onStopRunningSession={onStopRunningSession}
                    />
                  )}
                  {/* Without this the row rendered nothing underneath, which read
                      as "the sidebar is broken" rather than "this project has no
                      chats" / "nothing matched the search". */}
                  {!isCollapsed && projSessions.length === 0 && (
                    <ProjectEmptyRow
                      searching={!!searchQuery.trim()}
                      onNewSession={
                        onNewSessionInProject
                          ? () => onNewSessionInProject(normalizedProjectRoot)
                          : undefined
                      }
                    />
                  )}
                </div>
              );
            })}
            {normalizedWorkspaceRoot && !projects.some((p) => normalizeRoot(p.workspace_root) === normalizedWorkspaceRoot) && (
              <div key={normalizedWorkspaceRoot}>
                <div
                  className="relative flex items-center group"
                  onContextMenu={(e) => openProjectMenu(e, normalizedWorkspaceRoot)}
                >
                  <button
                    type="button"
                    onClick={() => toggleProject(normalizedWorkspaceRoot)}
                    aria-current="true"
                    aria-expanded={!collapsedProjects.has(normalizedWorkspaceRoot)}
                    className="flex-1 flex items-center gap-2.5 px-2.5 py-2 pr-16 rounded-xl min-w-0 text-left bg-[rgba(250,249,245,0.06)] text-[#faf9f5] hover:bg-[rgba(250,249,245,0.08)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title={`${currentProjectName} — click to ${collapsedProjects.has(normalizedWorkspaceRoot) ? 'expand' : 'collapse'} tasks`}
                  >
                    <FolderIcon className="w-4 h-4 text-[#a09d96] group-hover:text-[#D47A5A] flex-shrink-0" />
                    <span className="text-[13px] font-medium text-[#faf9f5] truncate">
                      {currentProjectName}
                    </span>
                  </button>
                  <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onNewSessionInProject?.(normalizedWorkspaceRoot); }}
                      className="click-scale flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.09)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                      title="Start a task in this project"
                      aria-label="Start a task in this project"
                    >
                      <SmallPlusIcon />
                    </button>
                    {(onRenameProject || onDeleteProject || onResetAgentState) && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openProjectMenu(e, normalizedWorkspaceRoot); }}
                        className="click-scale flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.09)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                        title="Project options"
                        aria-label="Project options"
                      >
                        <MoreIcon />
                      </button>
                    )}
                  </div>
                </div>
                {!collapsedProjects.has(normalizedWorkspaceRoot) && filterSessions(sessions).length > 0 && (
                  <SessionList
                    root={normalizedWorkspaceRoot}
                    sessions={filterSessions(sessions)}
                    activeSessionId={activeSessionId}
                    onSelectSession={onSelectSession}
                    onContext={openContextMenu}
                    renamingId={renamingId}
                    renameValue={renameValue}
                    onRenameChange={setRenameValue}
                    onRenameCommit={commitRename}
                    onRenameCancel={() => setRenamingId(null)}
                    isExpanded={expandedProjects.has(normalizedWorkspaceRoot)}
                    onToggleExpanded={() => toggleExpandedProject(normalizedWorkspaceRoot)}
                    searching={!!searchQuery.trim()}
                    runningSessionId={runningSessionId}
                    onStopRunningSession={onStopRunningSession}
                  />
                )}
                {!collapsedProjects.has(normalizedWorkspaceRoot) && filterSessions(sessions).length === 0 && (
                  <ProjectEmptyRow
                    searching={!!searchQuery.trim()}
                    onNewSession={
                      onNewSessionInProject
                        ? () => onNewSessionInProject(normalizedWorkspaceRoot)
                        : onNewSession
                    }
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* User profile footer removed by user request — the row was decorative
          (avatar + name + two dead buttons) and duplicated Settings in the
          side nav. Kept: nothing; onOpenPlugins is still reachable from the
          inspector's MCP panel. */}

      {/* Right-click context menu for sessions (Rename / Delete) */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="fixed z-50 min-w-[168px] rounded-2xl border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] p-1.5 shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {onRenameSession && (
            <button
              onClick={() => {
                const s = sessions.find((x) => x.id === contextMenu.sessionId)
                  ?? projectSessions?.get(workspaceRoot ?? '')?.find((x) => x.id === contextMenu.sessionId)
                  ?? Array.from(projectSessions?.values() ?? []).flat().find((x) => x.id === contextMenu.sessionId);
                if (s) startRename(s);
              }}
              className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5] transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
              </svg>
              Rename
            </button>
          )}
          {onDeleteSession && (
            <button
              onClick={() => handleDelete(contextMenu.sessionId)}
              className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[#e07070] hover:bg-[rgba(224,112,112,0.10)] transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3" />
              </svg>
              Delete
            </button>
          )}
        </div>
      )}

      {/* Context menu for projects (Rename / Delete) */}
      {projectMenu && (
        <div
          ref={projectMenuRef}
          className="fixed z-50 min-w-[180px] rounded-2xl border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] p-1.5 shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)]"
          style={{ left: projectMenu.x, top: projectMenu.y }}
        >
          {onRenameProject && (
            <button
              onClick={() => {
                const p = projects.find((x) => normalizeRoot(x.workspace_root) === projectMenu.root);
                if (p) startRenameProject(projectMenu.root, p.name);
              }}
              className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5] transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
              </svg>
              Rename project
            </button>
          )}
          {onResetAgentState && (
            <button
              onClick={() => handleResetAgentStateClick(projectMenu.root)}
              className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5] transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182" />
              </svg>
              Reset agent state
            </button>
          )}
          {onDeleteProject && (
            <button
              onClick={() => handleDeleteProjectClick(projectMenu.root)}
              className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[#e07070] hover:bg-[rgba(224,112,112,0.10)] transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3" />
              </svg>
              Delete project
            </button>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Renders the indented session list for a project, with top-5 truncation,
 * a "View all N chats" affordance, inline rename, and a right-click context
 * menu (Rename / Delete). Shared by the projects branch and the
 * current-workspace-not-in-projects branch so behaviour stays consistent.
 */
function SessionList({
  root,
  sessions,
  activeSessionId,
  onSelectSession,
  onContext,
  renamingId,
  renameValue,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  isExpanded,
  onToggleExpanded,
  searching,
  runningSessionId,
  onStopRunningSession,
}: {
  root: string;
  sessions: ChatSession[];
  activeSessionId: string | null;
  onSelectSession: (id: string, root?: string) => void;
  onContext: (e: React.MouseEvent, sessionId: string) => void;
  renamingId: string | null;
  renameValue: string;
  onRenameChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  isExpanded: boolean;
  onToggleExpanded: () => void;
  searching: boolean;
  runningSessionId?: string | null;
  onStopRunningSession?: () => void;
}) {
  const visible = searching ? sessions : (isExpanded ? sessions : sessions.slice(0, MAX_SESSIONS_PER_PROJECT));
  const hiddenCount = searching ? 0 : Math.max(0, sessions.length - MAX_SESSIONS_PER_PROJECT);

  return (
    <div className="mt-1 space-y-0.5 pb-1">
      {visible.map((thread) => {
        const isActive = thread.id === activeSessionId;
        const isRenaming = renamingId === thread.id;
        const isRunningHere = Boolean(runningSessionId && runningSessionId === thread.id);
        return (
          <div
            key={thread.id}
            data-active={isActive ? 'true' : undefined}
            className={`row-soft group/session relative w-full flex items-center justify-between gap-2 pl-9 pr-2 py-2 text-left ${
              isActive ? 'shadow-[inset_0_0_0_1px_rgba(193,95,60,0.2)]' : ''
            }`}
            onContextMenu={(e) => onContext(e, thread.id)}
          >
            <span className="flex items-center min-w-0 flex-1 gap-2">
              {/* Only a running agent gets a dot; the open task is the tinted pill. */}
              <span
                className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                  isRunningHere ? 'bg-[#D47A5A] shadow-[0_0_8px_rgba(212,122,90,0.8)] motion-safe:animate-pulse' : 'bg-transparent'
                }`}
                aria-hidden
              />
              {isRenaming ? (
                <input
                  type="text"
                  autoFocus
                  value={renameValue}
                  onChange={(e) => onRenameChange(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={onRenameCommit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); onRenameCommit(); }
                    if (e.key === 'Escape') { e.preventDefault(); onRenameCancel(); }
                  }}
                  className="flex-1 min-w-0 rounded-lg border border-[rgba(193,95,60,0.5)] bg-[#0e0e0d] px-2 py-1 text-[13px] text-[#faf9f5] outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => onSelectSession(thread.id, root)}
                  className="flex-1 min-w-0 text-left truncate"
                >
                  <span
                    className={`text-[13px] block truncate ${isActive ? 'font-medium text-[#faf9f5]' : 'text-[#c0bdb6]'}`}
                    title={threadLabel(thread.title)}
                  >
                    {threadLabel(thread.title)}
                  </span>
                </button>
              )}
            </span>
            {!isRenaming && (
              <span className="flex items-center gap-1 flex-shrink-0">
                {isRunningHere && onStopRunningSession && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onStopRunningSession();
                    }}
                    className="click-scale flex h-6 w-6 items-center justify-center rounded-lg text-[#D47A5A] hover:bg-[rgba(193,95,60,0.2)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title="Stop agent"
                    aria-label="Stop agent"
                    data-testid={`session-stop-${thread.id}`}
                  >
                    <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="6" y="6" width="12" height="12" rx="1.5" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onContext(e, thread.id);
                  }}
                  className="click-scale flex h-6 w-6 items-center justify-center rounded-lg text-[#a09d96] opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100 hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.09)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                  title="Task options"
                  aria-label="Task options"
                >
                  <MoreIcon />
                </button>
                <span className={`text-[11.5px] tabular-nums ${isRunningHere ? 'text-[#D47A5A]' : 'text-[#6c6a64]'}`}>
                  {isRunningHere ? 'Running' : formatRelativeTime(thread.updatedAt ?? thread.lastActiveAt)}
                </span>
              </span>
            )}
          </div>
        );
      })}
      {hiddenCount > 0 && !isExpanded && (
        <button
          onClick={onToggleExpanded}
          className="row-soft w-full text-left pl-9 pr-2 py-1.5 text-[12px] text-[#a09d96] hover:text-[#faf9f5]"
        >
          View all {sessions.length} tasks
        </button>
      )}
      {hiddenCount > 0 && isExpanded && (
        <button
          onClick={onToggleExpanded}
          className="row-soft w-full text-left pl-9 pr-2 py-1.5 text-[12px] text-[#a09d96] hover:text-[#faf9f5]"
        >
          Show less
        </button>
      )}
    </div>
  );
}

/**
 * Placeholder shown under a project row that has no chats to list, so an
 * expanded-but-empty project reads as "no chats yet" instead of looking like a
 * rendering failure. Also covers the "search matched nothing" case.
 */
function ProjectEmptyRow({
  searching,
  onNewSession,
}: {
  searching: boolean;
  onNewSession?: () => void;
}) {
  if (searching) {
    return (
      <p className="pl-9 pr-2 py-1.5 text-[12px] text-[#a09d96]" role="note">
        No matching tasks
      </p>
    );
  }
  return (
    <div className="pl-9 pr-2 py-1.5 flex items-center gap-2">
      <span className="text-[12px] text-[#a09d96]">No tasks yet</span>
      {onNewSession && (
        <button
          type="button"
          onClick={onNewSession}
          className="rounded-md text-[12px] font-medium text-[#D47A5A] hover:text-[#faf9f5] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
        >
          Start one
        </button>
      )}
    </div>
  );
}

function SidebarRow({
  icon,
  label,
  onClick,
  shortcut,
  primary,
  'data-testid': testId,
}: {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  primary?: boolean;
  shortcut?: string;
  'data-testid'?: string;
}) {
  return (
    <button
      onClick={() => onClick?.()}
      data-testid={testId}
      className={`row-soft group flex w-full items-center gap-3 px-2.5 py-2 text-left text-[13.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
        primary
          ? 'bg-[rgba(193,95,60,0.14)] text-[#faf9f5] shadow-[inset_0_0_0_1px_rgba(193,95,60,0.26)] hover:bg-[rgba(193,95,60,0.2)]'
          : 'text-[#c0bdb6] hover:text-[#faf9f5]'
      }`}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
          primary ? 'bg-[#C15F3C] text-white shadow-[0_4px_12px_-4px_rgba(193,95,60,0.8)]' : 'bg-[rgba(250,249,245,0.06)] text-[#a09d96] group-hover:text-[#D47A5A]'
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
      {shortcut && (
        <kbd className="shrink-0 rounded-md bg-[rgba(250,249,245,0.06)] px-1.5 py-0.5 font-mono text-[11px] leading-none text-[#a09d96]">{shortcut}</kbd>
      )}
    </button>
  );
}

function MoreIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </svg>
  );
}
function PlusIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
    </svg>
  );
}

function SmallPlusIcon() {
  return (
    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14m7-7H5" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="w-3.5 h-3.5 text-[#6c6a64] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
      <circle cx="11" cy="11" r="8" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35" />
    </svg>
  );
}

function SkillsImportIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v12m0 0l-4-4m4 4l4-4" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
    </svg>
  );
}

function FolderIcon({ className = 'w-4 h-4 text-[#6c6a64]' }: { className?: string }) {
  return (
    <svg className={`w-4 h-4 ${className}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
    </svg>
  );
}
