import { useEffect, useState, useMemo, useCallback, useImperativeHandle, forwardRef, useRef } from 'react';
import { GitStatusCard } from './GitStatusCard';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { SkillsPanel, SkillsIcon } from './SkillsPanel';
import { RulesPanel, RulesIcon } from './RulesPanel';
import { MemoryPanel, MemoryIcon } from './MemoryPanel';
import { PlanPanel } from './PlanPanel';
import { TasksPanel } from './TasksPanel';
import { DatabasePanel } from './DatabasePanel';
import { SubagentsPanel } from './SubagentsPanel';
import { McpPanel, McpIcon } from './McpPanel';
import { RewindPanel } from './RewindPanel';
import { readWorkspaceFile, runGitCommand, mcpListServers, getSandboxStatus } from '../../lib/coding/tauri';
import type { RewindPoint } from '../../lib/coding/rewindStore';
import type { InspectorView, PendingEdit, CommandHistoryItem } from '../../lib/coding/types';
import type { PlanState } from '../../lib/coding/agentRunner';

export type { InspectorView };

export interface AgentInspectorHandle {
  openView: (view: InspectorView) => void;
}

interface AgentInspectorProps {
  view?: InspectorView;
  defaultView?: InspectorView;
  workspaceRoot: string;
  pendingEdits?: PendingEdit[];
  /** Applied this turn (including auto-applied) so Review stays useful after accept. */
  turnChanges?: PendingEdit[];
  branchName?: string;
  contextFiles?: string[];
  onRemoveContextFile?: (path: string) => void;
  onAddContextFile?: () => void;
  onViewChange?: (view: InspectorView) => void;
  onClose?: () => void;
  onRejectEdit?: (id: string) => void;
  onRefreshEdits?: () => void;
  onUndoAll?: () => void | Promise<void>;
  planRefreshKey?: number;
  plan?: PlanState | null;
  commandHistory?: CommandHistoryItem[];
  commandBadgeCount?: number;
  onClearCommandBadge?: () => void;
  onOpenGitDiff?: (path: string) => void;
  gitRefreshKey?: number;
  /** Controlled set of skill ids the user has turned OFF. */
  disabledSkillIds?: string[];
  /** Called when the user toggles a skill (only when disabledSkillIds is provided). */
  onDisabledSkillsChange?: (ids: string[]) => void;
  /** Currently active agent session id (used by the Database inspector). */
  activeSessionId?: string | null;
  /** Bumped to force the SkillsPanel to re-discover skills (after create/add). */
  skillRefreshKey?: number;
  onBrowseGlobalSkills?: () => void;
  onNewSkill?: () => void;
  /** Pass the active model down for LLM tools (e.g. natural language rule generation) */
  selectedModel?: string;
  /** Opens the full MCP page (marketplace + server config) from the MCP panel. */
  onOpenMcpPage?: () => void;
  /** Bumped to force the MCP panel to re-query server status. */
  mcpRefreshKey?: number;
  /** Rewind points for the active session (Codex-style checkpoints), newest first. */
  rewindPoints?: RewindPoint[];
  /** Restore the session to a checkpoint (files + conversation). */
  onRewindTo?: (pointId: string) => void;
  /** Snapshot the workspace now (manual checkpoint). */
  onCreateCheckpoint?: () => void;
  /** True while a rewind is in flight (disables confirm buttons). */
  rewindBusy?: boolean;
}

function viewTitle(view: InspectorView): string {
  switch (view.type) {
    case 'git':
      return 'Git';
    case 'environment':
      return 'Environment';
    case 'review':
      return 'Review';
    case 'plan':
      return 'Plan';
    case 'tasks':
      return 'Tasks';
    case 'subagents':
      return 'Subagents';
    case 'mcp':
      return 'MCP servers';
    case 'rewind':
      return 'Rewind';
    case 'sources':
      return 'Sources';
    case 'skills':
      return 'Skills';
    case 'rules':
      return 'Rules';
    case 'memory':
      return 'Memory';
    case 'file':
      return view.path;
    case 'diff':
      return `Diff: ${view.path}`;
    case 'command':
      return 'Command';
    case 'database':
      return 'Database';
    default:
      return 'Inspector';
  }
}

const EMPTY_PENDING_EDITS: PendingEdit[] = [];
const EMPTY_TURN: PendingEdit[] = [];

export const AgentInspector = forwardRef<AgentInspectorHandle, AgentInspectorProps>(
  function AgentInspector({ view: controlledView, defaultView, workspaceRoot, pendingEdits: pendingEditsProp, turnChanges: turnChangesProp, branchName, contextFiles, onRemoveContextFile, onAddContextFile, onViewChange, onClose, onRejectEdit, onRefreshEdits, onUndoAll, planRefreshKey, plan, commandHistory, commandBadgeCount = 0, onClearCommandBadge, onOpenGitDiff, gitRefreshKey, disabledSkillIds: disabledSkillIdsProp, onDisabledSkillsChange, activeSessionId, skillRefreshKey, onBrowseGlobalSkills, onNewSkill, selectedModel, onOpenMcpPage, mcpRefreshKey, rewindPoints, onRewindTo, onCreateCheckpoint, rewindBusy }, ref) {
  const pendingEdits = pendingEditsProp ?? EMPTY_PENDING_EDITS;
  const turnChanges = turnChangesProp ?? EMPTY_TURN;
  const reviewItems = useMemo(() => {
    const byPath = new Map<string, PendingEdit>();
    for (const e of turnChanges) {
      byPath.set(e.path.replace(/\\/g, '/').toLowerCase(), e);
    }
    for (const e of pendingEdits) {
      byPath.set(e.path.replace(/\\/g, '/').toLowerCase(), e);
    }
    return Array.from(byPath.values());
  }, [pendingEdits, turnChanges]);
  const [internalView, setInternalView] = useState<InspectorView>(defaultView ?? { type: 'environment' });
  const [internalDisabledSkillIds, setInternalDisabledSkillIds] = useState<Set<string>>(new Set());
  // When the parent lifts ownership (AgentTab), use the controlled set;
  // otherwise keep local state so the panel still works standalone.
  const disabledSkillIds = disabledSkillIdsProp
    ? new Set(disabledSkillIdsProp)
    : internalDisabledSkillIds;
  const setDisabledSkillIds = disabledSkillIdsProp
    ? (updater: (prev: Set<string>) => Set<string>) =>
        onDisabledSkillsChange?.(Array.from(updater(disabledSkillIds)))
    : setInternalDisabledSkillIds;
  const view = controlledView ?? internalView;
  // Command history is shared by the mounted agent tab, but each entry is now
  // tagged with its producing session. Never let output from another chat show
  // up in this chat's sidebar. Legacy untagged entries are intentionally hidden
  // once a concrete session exists rather than risking a cross-chat leak.
  const sessionCommandHistory = useMemo(() => {
    // Standalone inspector/tests do not provide a session. Preserve their
    // supplied history; the production AgentTab always supplies the concrete
    // active id and therefore gets strict per-session filtering below.
    if (!activeSessionId) return commandHistory ?? [];
    return (commandHistory ?? []).filter((item) => item.sessionId === activeSessionId);
  }, [activeSessionId, commandHistory]);


  // Navigation history stack so the Back button returns to the previous view
  // (e.g. Review → Diff → Back returns to Review, not Environment).
  const [viewHistory, setViewHistory] = useState<InspectorView[]>([]);
  const prevViewRef = useRef<InspectorView | null>(null);
  // Flag: when set, the next controlledView change originated from an internal
  // handleViewChange/openView call — skip the history push (it already pushed).
  const internalNavRef = useRef(false);

  // When the controlled view changes externally (e.g. AgentTab calls
  // setInspectorView directly from a chat card click), push the previous
  // view onto the history stack so Back works.
  useEffect(() => {
    if (internalNavRef.current) {
      // This change came from handleViewChange/openView — already pushed.
      internalNavRef.current = false;
      prevViewRef.current = controlledView ?? null;
      return;
    }
    if (controlledView && prevViewRef.current && prevViewRef.current !== controlledView) {
      setViewHistory((prev) => [...prev, prevViewRef.current as InspectorView]);
    }
    prevViewRef.current = controlledView ?? null;
  }, [controlledView]);

  useImperativeHandle(ref, () => ({
    openView: (next: InspectorView) => {
      setViewHistory((prev) => [...prev, internalView]);
      setInternalView(next);
      internalNavRef.current = true;
      onViewChange?.(next);
    },
  }));

  const handleViewChange = (next: InspectorView) => {
    setViewHistory((prev) => [...prev, view]);
    setInternalView(next);
    internalNavRef.current = true;
    onViewChange?.(next);
  };

  const handleBack = () => {
    // Mark the navigation as internal BEFORE changing the view. Without this the
    // controlledView effect treats Back as an external navigation and pushes the
    // view we just left back onto the stack, so Back ping-ponged between two
    // views instead of unwinding.
    internalNavRef.current = true;
    if (viewHistory.length > 0) {
      const prev = viewHistory[viewHistory.length - 1];
      setViewHistory((hist) => hist.slice(0, -1));
      setInternalView(prev);
      onViewChange?.(prev);
    } else {
      // No history — go to environment as the default home view.
      setInternalView({ type: 'environment' });
      onViewChange?.({ type: 'environment' });
    }
  };

  const handleOpenGitDiff = useCallback((path: string) => {
    handleViewChange({ type: 'diff', path });
    onOpenGitDiff?.(path);
  }, [onOpenGitDiff]);

  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);

  useEffect(() => {
    if (view.type !== 'file') {
      setFileContent(null);
      setFileError(null);
      setFileLoading(false);
      return;
    }

    if ('content' in view && view.content !== undefined) {
      setFileContent(view.content);
      setFileError(null);
      setFileLoading(false);
      return;
    }

    let cancelled = false;
    setFileLoading(true);
    setFileError(null);
    setFileContent(null);

    readWorkspaceFile(view.path, workspaceRoot)
      .then((content) => {
        if (cancelled) return;
        setFileContent(content);
      })
      .catch((err) => {
        if (cancelled) return;
        setFileError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (cancelled) return;
        setFileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [view, workspaceRoot]);

  const [resolvedDiff, setResolvedDiff] = useState<{ original: string; proposed: string } | null>(null);
  const [resolvedDiffLoading, setResolvedDiffLoading] = useState(false);
  const [resolvedDiffError, setResolvedDiffError] = useState<string | null>(null);

  useEffect(() => {
    if (view.type !== 'diff') {
      setResolvedDiff(null);
      setResolvedDiffError(null);
      setResolvedDiffLoading(false);
      return;
    }

    if ('oldText' in view && 'newText' in view) {
      setResolvedDiff({ original: view.oldText, proposed: view.newText });
      setResolvedDiffError(null);
      setResolvedDiffLoading(false);
      return;
    }

    const pendingEdit =
      'editId' in view
        ? pendingEdits.find((e) => e.id === view.editId) ||
          turnChanges.find((e) => e.id === view.editId) ||
          turnChanges.find((e) => e.path === view.path) ||
          reviewItems.find((e) => e.id === view.editId)
        : undefined;
    if (pendingEdit) {
      setResolvedDiff({ original: pendingEdit.original, proposed: pendingEdit.proposed });
      setResolvedDiffError(null);
      setResolvedDiffLoading(false);
      return;
    }

    let cancelled = false;
    setResolvedDiffLoading(true);
    setResolvedDiffError(null);
    setResolvedDiff(null);

    (async () => {
      try {
        let gitRoot = workspaceRoot;
        try {
          gitRoot = (await runGitCommand(workspaceRoot, ['rev-parse', '--show-toplevel'])).trim() || workspaceRoot;
        } catch {
          gitRoot = '';
        }
        if (!gitRoot) {
          // Non-git workspace: show full file as added when readable.
          try {
            const proposed = await readWorkspaceFile(view.path, workspaceRoot);
            if (cancelled) return;
            setResolvedDiff({ original: '', proposed });
            setResolvedDiffLoading(false);
            return;
          } catch {
            if (cancelled) return;
            setResolvedDiffError('No git history and file could not be read.');
            setResolvedDiffLoading(false);
            return;
          }
        }

        const gitPath = ('oldPath' in view && view.oldPath) ? view.oldPath : view.path;
        const worktreePath = view.path;

        let original = '';
        let proposed = '';
        try {
          original = await runGitCommand(gitRoot, ['show', `HEAD:${gitPath}`]);
        } catch {
          original = '';
        }
        try {
          proposed = await readWorkspaceFile(worktreePath, gitRoot);
        } catch {
          proposed = '';
        }
        if (cancelled) return;
        setResolvedDiff({ original, proposed });
      } catch (err) {
        if (cancelled) return;
        setResolvedDiffError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setResolvedDiffLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [view, workspaceRoot, pendingEdits, turnChanges, reviewItems]);

  const activeEdit = useMemo(() => {
    if (view.type !== 'diff' || !resolvedDiff) return null;
    return {
      id: 'editId' in view ? view.editId : `diff-${Date.now()}`,
      path: view.path,
      original: resolvedDiff.original,
      proposed: resolvedDiff.proposed,
      description: 'Diff view',
      kind: 'edit' as const,
      addedLines: 0,
      removedLines: 0,
      status: 'pending' as const,
      editCount: 1,
    };
  }, [view, resolvedDiff]);

  const isDetailView = view.type !== 'environment';

  return (
    <div className="w-full h-full min-w-0 flex flex-col bg-[#111110] text-[#faf9f5] pointer-events-auto overflow-x-hidden">
      {/* Header bar */}
      <div className="flex items-center justify-between px-3 h-10 flex-shrink-0 border-b border-[rgba(250,249,245,0.05)] min-w-0">
        {isDetailView ? (
          <>
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={handleBack}
                className="p-1 rounded-md text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
                title="Back"
                aria-label="Back to previous inspector view"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </button>
              <span className="text-[12px] font-medium text-[#a09d96] truncate">{viewTitle(view)}</span>
            </div>
          </>
        ) : (
          <span className="text-[12px] font-medium text-[#a09d96]">Environment</span>
        )}
        <div className="flex items-center gap-1">
          {view.type === 'environment' && (
            <button
              type="button"
              onClick={onAddContextFile}
              disabled={!onAddContextFile}
              className="p-1 rounded-md text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              title="Add context file"
              aria-label="Add context file"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
              title="Close inspector"
              aria-label="Close inspector"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 min-w-0 h-full flex flex-col overflow-hidden overflow-x-hidden">
        {view.type === 'environment' && (
          <EnvironmentPanel
            pendingEdits={pendingEdits}
            turnChangeCount={turnChanges.length}
            workspaceRoot={workspaceRoot}
            branchName={branchName}
            contextFiles={contextFiles}
            planRefreshKey={planRefreshKey}
            plan={plan}
            currentView={view}
            commandHistory={sessionCommandHistory}
            commandBadgeCount={commandBadgeCount}
            onClearCommandBadge={onClearCommandBadge}
            onViewChange={handleViewChange}
            mcpRefreshKey={mcpRefreshKey}
            rewindPoints={rewindPoints}
          />
        )}

        {view.type === 'review' && (
          <div className="h-full overflow-hidden">
            <ReviewPanel
              pendingEdits={reviewItems}
              pendingCount={pendingEdits.length}
              onViewChange={handleViewChange}
              onRefreshEdits={onRefreshEdits}
              onUndoAll={onUndoAll}
            />
          </div>
        )}

        {view.type === 'plan' && (
          <div className="h-full overflow-hidden">
            <PlanPanel workspaceRoot={workspaceRoot} planRefreshKey={planRefreshKey} plan={plan} />
          </div>
        )}

        {view.type === 'tasks' && (
          <div className="h-full overflow-hidden">
            <TasksPanel workspaceRoot={workspaceRoot} planRefreshKey={planRefreshKey} plan={plan} />
          </div>
        )}

        {view.type === 'subagents' && (
          <div className="h-full overflow-hidden">
            <SubagentsPanel sessionId={activeSessionId} />
          </div>
        )}

        {view.type === 'mcp' && (
          <div className="h-full overflow-hidden">
            <McpPanel onOpenMcpPage={onOpenMcpPage} refreshKey={mcpRefreshKey} />
          </div>
        )}

        {view.type === 'rewind' && (
          <div className="h-full overflow-hidden">
            <RewindPanel
              rewindPoints={rewindPoints ?? []}
              onRewindTo={(id) => onRewindTo?.(id)}
              onCreateCheckpoint={onCreateCheckpoint}
              busy={rewindBusy}
            />
          </div>
        )}

        {view.type === 'sources' && (
          <div className="h-full overflow-hidden">
            <SourcesPanel workspaceRoot={workspaceRoot} contextFiles={contextFiles ?? []} onRemoveContextFile={onRemoveContextFile} onAddContextFile={onAddContextFile} />
          </div>
        )}

        {view.type === 'skills' && (
          <div className="h-full overflow-hidden">
            <SkillsPanel
              workspaceRoot={workspaceRoot}
              disabledIds={Array.from(disabledSkillIds)}
              refreshKey={skillRefreshKey}
              onBrowseGlobalSkills={onBrowseGlobalSkills}
              onNewSkill={onNewSkill}
              onToggleSkill={(id) => {
                setDisabledSkillIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) {
                    next.delete(id);
                  } else {
                    next.add(id);
                  }
                  return next;
                });
              }}
            />
          </div>
        )}

        {/* UX-21: raw DB browser is a GA footgun — only ship in dev builds. */}
        {view.type === 'database' && import.meta.env.DEV && (
          <DatabasePanel
            workspaceRoot={workspaceRoot}
            // A `temp-` draft session has no DB row yet.
            activeSessionId={
              activeSessionId && !activeSessionId.startsWith('temp-') ? activeSessionId : null
            }
          />
        )}
        {view.type === 'database' && !import.meta.env.DEV && (
          <div className="flex flex-col items-center justify-center h-full px-6 text-center text-[12px] text-[#6c6a64]">
            <p>Database inspector is only available in development builds.</p>
          </div>
        )}

        {view.type === 'rules' && (
          <div className="h-full overflow-hidden">
            <RulesPanel workspaceRoot={workspaceRoot} selectedModel={selectedModel} />
          </div>
        )}

        {view.type === 'memory' && (
          <div className="h-full overflow-hidden">
            <MemoryPanel workspaceRoot={workspaceRoot} />
          </div>
        )}

        {view.type === 'git' && (
          <div className="h-full p-2">
            <GitStatusCard workspaceRoot={workspaceRoot} onOpenDiff={handleOpenGitDiff} gitRefreshKey={gitRefreshKey} />
          </div>
        )}

        {view.type === 'file' && (
          <div className="w-full h-full overflow-auto bg-[#111110]">
            {fileLoading && (
              <div className="flex items-center justify-center h-full text-[12px] text-[#6c6a64]">
                Loading…
              </div>
            )}
            {fileError && (
              <div className="p-4 text-[12px] text-[#E07070]">
                Failed to read file: {fileError}
              </div>
            )}
            {!fileLoading && !fileError && fileContent !== null && (
              <pre className="p-3 text-[12px] font-mono whitespace-pre-wrap break-all text-[#a09d96]">
                <code>{fileContent}</code>
              </pre>
            )}
          </div>
        )}

        {view.type === 'diff' && (
          <div className="w-full h-full overflow-auto p-4 bg-[#111110]">
            {resolvedDiffLoading ? (
              <div className="flex items-center justify-center h-full text-[12px] text-[#6c6a64]">
                Loading diff…
              </div>
            ) : resolvedDiffError ? (
              <div className="p-4 text-[12px] text-[#E07070]">
                Failed to load diff: {resolvedDiffError}
              </div>
            ) : activeEdit ? (
              <div className="space-y-3 min-w-0">
                <div className="text-[11px] font-mono text-[#6c6a64] truncate" title={activeEdit.path}>
                  {activeEdit.path}
                </div>
                <DiffViewer oldText={activeEdit.original} newText={activeEdit.proposed} />
                {/* Auto-applied edits — only Undo, never Accept/Reject gates */}
                {onUndoAll && (
                  <button
                    type="button"
                    onClick={() => {
                      if ('editId' in view && onRejectEdit) onRejectEdit(view.editId);
                      else void onUndoAll();
                    }}
                    className="w-full px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[rgba(250,249,245,0.06)] text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.1)] border border-[rgba(250,249,245,0.08)] transition-colors"
                  >
                    {'editId' in view && onRejectEdit ? 'Undo this file' : 'Undo all changes'}
                  </button>
                )}
              </div>
            ) : (
              <div className="text-[12px] text-[#6c6a64]">
                No diff available for {view.path}.
              </div>
            )}
          </div>
        )}

        {view.type === 'command' && (
          <CommandHistoryPanel
            view={view}
            commandHistory={sessionCommandHistory}
            onViewChange={handleViewChange}
          />
        )}
      </div>
    </div>
  );
});

/* ────────────────────────────────────────────────────────────
   Environment Panel — Codex-style right sidebar
   ──────────────────────────────────────────────────────────── */

function EnvironmentPanel({
  pendingEdits,
  turnChangeCount = 0,
  workspaceRoot,
  branchName,
  contextFiles,
  planRefreshKey,
  plan,
  currentView,
  commandHistory,
  commandBadgeCount,
  onClearCommandBadge,
  onViewChange,
  mcpRefreshKey,
  rewindPoints,
}: {
  pendingEdits: PendingEdit[];
  turnChangeCount?: number;
  workspaceRoot: string;
  branchName?: string;
  contextFiles?: string[];
  planRefreshKey?: number;
  plan?: PlanState | null;
  currentView: InspectorView;
  commandHistory?: CommandHistoryItem[];
  commandBadgeCount?: number;
  onClearCommandBadge?: () => void;
  onViewChange: (view: InspectorView) => void;
  mcpRefreshKey?: number;
  rewindPoints?: RewindPoint[];
}) {
  const [githubUrl, setGithubUrl] = useState<string | null>(null);
  // Sandbox status: shows whether the OS-level containment layer is pinned to
  // this workspace. Non-fatal — file ops stay workspace-guarded either way.
  const [sandboxActive, setSandboxActive] = useState(false);
  const [sandboxProfile, setSandboxProfile] = useState('none');
  // Lightweight MCP summary for the row badge. Failures are non-fatal: the row
  // still navigates to the MCP panel, which surfaces the real error.
  const [mcpRunningCount, setMcpRunningCount] = useState(0);
  const [mcpToolCount, setMcpToolCount] = useState(0);
  const totalAdded = pendingEdits.reduce((sum, e) => sum + e.addedLines, 0);
  const totalRemoved = pendingEdits.reduce((sum, e) => sum + e.removedLines, 0);
  const changesBadge = Math.max(pendingEdits.length, turnChangeCount);

  useEffect(() => {
    let cancelled = false;
    getSandboxStatus()
      .then((status) => {
        if (cancelled) return;
        setSandboxActive(status.active);
        setSandboxProfile(status.profile);
      })
      .catch(() => {
        if (cancelled) return;
        setSandboxActive(false);
        setSandboxProfile('none');
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);

  useEffect(() => {
    let cancelled = false;
    mcpListServers()
      .then((servers) => {
        if (cancelled) return;
        const running = servers.filter((s) => s.running);
        setMcpRunningCount(running.length);
        setMcpToolCount(running.reduce((sum, s) => sum + (s.tool_count || 0), 0));
      })
      .catch(() => {
        if (cancelled) return;
        setMcpRunningCount(0);
        setMcpToolCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [mcpRefreshKey]);

  useEffect(() => {
    let cancelled = false;
    runGitCommand(workspaceRoot, ['remote', 'get-url', 'origin'])
      .then((url) => {
        if (cancelled) return;
        const normalized = normalizeGitRemoteUrl(url.trim());
        setGithubUrl(normalized);
      })
      .catch(() => {
        if (cancelled) return;
        setGithubUrl(null);
      });
    return () => { cancelled = true; };
  }, [workspaceRoot]);

  return (
    <div className="h-full overflow-y-auto">
      {/* Changes row — Codex-style with prominent stats */}
      <div className="p-2 space-y-0.5">
        <InspectorRow
          icon={<ChangesIcon />}
          label="Changes"
          badge={changesBadge > 0 ? changesBadge : undefined}
          stat={
            (totalAdded > 0 || totalRemoved > 0) ? (
              <span className="text-[11px] font-mono tabular-nums">
                <span className="text-[#7AC090]">+{totalAdded.toLocaleString()}</span>{' '}
                <span className="text-[#E07070]">-{totalRemoved.toLocaleString()}</span>
              </span>
            ) : null
          }
          onClick={() => onViewChange({ type: 'review' })}
        />
        <InspectorRow
          icon={<TerminalIcon />}
          label="Command Output"
          badge={commandBadgeCount && commandBadgeCount > 0 ? commandBadgeCount : undefined}
          onClick={() => {
            const lastItem = commandHistory?.[commandHistory.length - 1];
            if (lastItem) {
              onViewChange({ type: 'command', selectedCommandId: lastItem.id });
            } else {
              onViewChange({ type: 'command' });
            }
            onClearCommandBadge?.();
          }}
        />
        <InspectorRow
          icon={<MonitorIcon />}
          label="Local"
          muted
        />
        {branchName && (
          <InspectorRow
            icon={<BranchIcon />}
            label={branchName}
            chevron
            onClick={() => onViewChange({ type: 'git' })}
          />
        )}
        <InspectorRow
          icon={<CommitIcon />}
          label="Commit or push"
          onClick={() => onViewChange({ type: 'git' })}
        />
        <InspectorRow
          icon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12.066 11.2a1 1 0 000 1.6l5.334 4A1 1 0 0019 16V8a1 1 0 00-1.6-.8l-5.333 4zM6 8v8m3-9H5a1 1 0 00-1 1v7a1 1 0 001 1h4a1 1 0 001-1V9a1 1 0 00-1-1z" />
            </svg>
          }
          label="Rewind"
          badge={rewindPoints && rewindPoints.length > 0 ? rewindPoints.length : undefined}
          onClick={() => onViewChange({ type: 'rewind' })}
        />
        {githubUrl && (
          <InspectorRow
            icon={<GlobeIcon />}
            label={gitRemoteLabel(githubUrl)}
            onClick={() => window.open(githubUrl, '_blank', 'noopener,noreferrer')}
          />
        )}
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Plan section — Codex-inspired */}
      <div className="p-2 space-y-0.5">
        <SectionHeader label="Plan" />
        <InspectorRow
          icon={<PlanIcon />}
          label="View agent plan"
          dot={!!planRefreshKey && planRefreshKey > 0 && currentView.type !== 'plan'}
          badge={plan ? 'md' : undefined}
          onClick={() => onViewChange({ type: 'plan' })}
        />
        <InspectorRow
          icon={<svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>}
          label="View tasks"
          badge={plan?.steps?.length ? `${plan.steps.filter(t => t.done).length}/${plan.steps.length}` : undefined}
          onClick={() => onViewChange({ type: 'tasks' })}
        />
        <InspectorRow
          icon={<svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>}
          label="Subagents"
          onClick={() => onViewChange({ type: 'subagents' })}
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Sources section — Codex-inspired */}
      <div className="p-2">
        <SectionHeader label="Sources" />
        <InspectorRow
          icon={<SourcesIcon />}
          label="Context files"
          badge={(contextFiles?.length ?? 0) > 0 ? contextFiles!.length : undefined}
          onClick={() => onViewChange({ type: 'sources' })}
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Skills section */}
      <div className="p-2">
        <SectionHeader label="Skills" />
        <InspectorRow
          icon={<SkillsIcon className="w-4 h-4" />}
          label="Available skills"
          onClick={() => onViewChange({ type: 'skills' })}
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Sandbox section — backend containment layer status. */}
      <div className="p-2">
        <SectionHeader label="Sandbox" />
        <InspectorRow
          icon={
            <span
              className={`w-3.5 h-3.5 rounded-full flex-shrink-0 ${
                sandboxActive ? 'bg-[#5a9a6e]' : 'bg-[#4a4844]'
              }`}
              title={sandboxActive ? 'Sandbox active' : 'Sandbox inactive'}
            />
          }
          label={sandboxActive ? 'Containment active' : 'Containment off'}
          stat={
            sandboxActive ? (
              <span className="text-[11px] font-mono tabular-nums text-[#6c6a64]">
                {sandboxProfile}
              </span>
            ) : (
              <span className="text-[11px] text-[#6c6a64]">workspace-guarded</span>
            )
          }
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* MCP section — the agent calls these as mcp_<server>__<tool>, so the
          sidebar needs to show which servers are actually up. */}
      <div className="p-2">
        <SectionHeader label="MCP" />
        <InspectorRow
          icon={<McpIcon className="w-4 h-4" />}
          label="Connected servers"
          badge={mcpRunningCount > 0 ? mcpRunningCount : undefined}
          stat={
            mcpToolCount > 0 ? (
              <span className="text-[11px] font-mono tabular-nums text-[#6c6a64]">
                {mcpToolCount} tools
              </span>
            ) : null
          }
          onClick={() => onViewChange({ type: 'mcp' })}
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* UX-21: Database section only in DEV builds */}
      {import.meta.env.DEV && (
        <>
          <div className="p-2">
            <SectionHeader label="Database" />
            <InspectorRow
              icon={<SourcesIcon />}
              label="View stored sessions"
              onClick={() => onViewChange({ type: 'database' })}
            />
          </div>

          <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />
        </>
      )}

      {/* Rules section */}
      <div className="p-2">
        <SectionHeader label="Rules" />
        <InspectorRow
          icon={<RulesIcon className="w-4 h-4" />}
          label="Project rules"
          onClick={() => onViewChange({ type: 'rules' })}
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Memory section */}
      <div className="p-2">
        <SectionHeader label="Memory" />
        <InspectorRow
          icon={<MemoryIcon className="w-4 h-4" />}
          label="Project memory"
          onClick={() => onViewChange({ type: 'memory' })}
        />
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Sources Panel — shows context files the agent has accessed
   ──────────────────────────────────────────────────────────── */

function SourcesPanel({
  workspaceRoot: _workspaceRoot,
  contextFiles,
  onRemoveContextFile,
  onAddContextFile,
}: {
  workspaceRoot: string;
  contextFiles: string[];
  onRemoveContextFile?: (path: string) => void;
  onAddContextFile?: () => void;
}) {
  // Drop junk (commands, dirs, fragments) — Sources must list real files only.
  const files = contextFiles.filter((p) => {
    if (!p || typeof p !== 'string') return false;
    const base = p.split(/[\\/]/).pop() || '';
    if (!base || base.length < 2) return false;
    if (p.endsWith('/') || p.endsWith('\\')) return false;
    if (/\s/.test(p) && !/^[a-zA-Z]:[\\/]/.test(p) && !p.startsWith('/')) return false;
    return /\.[a-zA-Z0-9]{1,16}$/.test(base) || /^(Dockerfile|Makefile|LICENSE|README)$/i.test(base);
  });

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <SourcesIcon className="w-5 h-5 text-[#6c6a64]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No context files yet.</p>
        <p className="text-[11px] text-[#6c6a64] max-w-[200px] mb-3">
          Pin files into the agent's prompt so it reasons about them up front.
        </p>
        {onAddContextFile && (
          <button
            type="button"
            onClick={onAddContextFile}
            className="px-3 py-1.5 rounded-lg bg-[rgba(250,249,245,0.06)] text-[12px] text-[#faf9f5] hover:bg-[rgba(250,249,245,0.10)] transition-colors"
          >
            Add context file
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-2">
      <ul className="space-y-1">
        {files.map((path) => {
          const fileName = path.split(/[\\/]/).pop() || path;
          return (
            <li
              key={path}
              className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[rgba(250,249,245,0.02)] border border-[rgba(250,249,245,0.04)] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
            >
              <span
                className="text-[12px] text-[#a09d96] truncate min-w-0"
                title={path}
              >
                {fileName}
              </span>
              <button
                type="button"
                onClick={() => onRemoveContextFile?.(path)}
                className="flex-shrink-0 p-1 rounded-md text-[#6c6a64] hover:text-[#E07070] hover:bg-[rgba(224,112,112,0.08)] transition-colors"
                title={`Remove ${path}`}
                aria-label={`Remove context file ${fileName}`}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                  <path d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Review Panel — shows pending edits / diffs
   ──────────────────────────────────────────────────────────── */

function ReviewPanel({
  pendingEdits,
  onViewChange,
  onRefreshEdits,
  onUndoAll,
}: {
  pendingEdits: PendingEdit[];
  pendingCount?: number;
  onViewChange: (view: InspectorView) => void;
  onRefreshEdits?: () => void;
  onUndoAll?: () => void | Promise<void>;
}) {
  const totalAdded = pendingEdits.reduce((sum, e) => sum + (e.addedLines || 0), 0);
  const totalRemoved = pendingEdits.reduce((sum, e) => sum + (e.removedLines || 0), 0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const run = async (fn?: () => void | Promise<void>) => {
    if (!fn || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full min-w-0 overflow-y-auto overflow-x-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.05)] min-w-0">
        <span className="text-[11px] text-[#a09d96] shrink-0">Last turn</span>
        <span className="text-[11px] font-mono tabular-nums shrink-0">
          <span className="text-[#7AC090]">+{totalAdded.toLocaleString()}</span>{' '}
          <span className="text-[#E07070]">-{totalRemoved.toLocaleString()}</span>
        </span>
      </div>

      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.04)] min-w-0">
        <button
          type="button"
          disabled={busy || pendingEdits.length === 0}
          onClick={() => run(onUndoAll)}
          className="flex-1 min-w-0 px-2.5 py-1.5 text-[11px] font-medium rounded-lg bg-[rgba(250,249,245,0.06)] text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.1)] border border-[rgba(250,249,245,0.08)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Undo all
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(onRefreshEdits)}
          className="p-1.5 rounded text-[#6c6a64] hover:text-[#a09d96] transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
          title="Refresh"
          aria-label="Refresh"
        >
          {busy ? (
            <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
            </svg>
          ) : (
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          )}
        </button>
      </div>

      {actionError && (
        <div role="alert" className="mx-3 mt-2 rounded-lg border border-[rgba(224,112,112,0.2)] bg-[rgba(224,112,112,0.05)] px-2.5 py-2 text-[11px] text-[#E07070] break-words">
          {actionError}
        </div>
      )}

      <div className="p-2 space-y-1 min-w-0" aria-live="polite">
        {pendingEdits.length === 0 && (
          <div className="text-center py-8 text-[12px] text-[#6c6a64] px-3">
            No file changes this turn.
            <p className="mt-1 text-[11px] text-[#6c6a64]">Edits auto-apply. Use Undo on a chat card to revert a turn.</p>
          </div>
        )}
        {pendingEdits.map((edit) => {
          const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
          const ext = fileName.split('.').pop() || '';
          return (
            <button
              key={edit.id}
              type="button"
              onClick={() => {
                onViewChange({
                  type: 'diff',
                  editId: edit.id,
                  path: edit.path,
                  oldText: edit.original ?? '',
                  newText: edit.proposed ?? '',
                });
              }}
              className="w-full min-w-0 flex items-center justify-between gap-2 px-3 py-2 text-left rounded-lg border border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.02)] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
            >
              <div className="flex items-center gap-2 min-w-0 overflow-hidden">
                <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-medium bg-[rgba(250,249,245,0.05)] text-[#6c6a64] uppercase shrink-0">
                  {ext || 'file'}
                </span>
                <span className="text-[12px] text-[#e8e4dc] truncate font-mono" title={edit.path}>
                  {edit.path.replace(/\\/g, '/')}
                </span>
              </div>
              <span className="text-[10px] font-mono tabular-nums shrink-0">
                <span className="text-[#7AC090]">+{edit.addedLines}</span>{' '}
                <span className="text-[#E07070]">-{edit.removedLines}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Command History Panel — split-pane command output history
   ──────────────────────────────────────────────────────────── */

function CommandHistoryPanel({
  view,
  commandHistory,
  onViewChange,
}: {
  view: Extract<InspectorView, { type: 'command' }>;
  commandHistory: CommandHistoryItem[];
  onViewChange: (view: InspectorView) => void;
}) {
  const selectedId = view.selectedCommandId ?? commandHistory[commandHistory.length - 1]?.id;
  const selectedItem = commandHistory.find((item) => item.id === selectedId);

  if (commandHistory.length === 0) {
    return (
      <div className="w-full h-full flex items-center justify-center p-6 text-center">
        <p className="text-[13px] text-[#6c6a64]">No command output yet.</p>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex bg-[#111110]">
      <div className="w-1/3 min-w-0 h-full overflow-y-auto border-r border-[rgba(250,249,245,0.05)]">
        <div className="p-2 space-y-1">
          {commandHistory.map((item, index) => {
            const isSelected = item.id === selectedId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onViewChange({ type: 'command', selectedCommandId: item.id })}
                className={`w-full text-left px-2 py-1.5 rounded-lg transition-colors ${
                  isSelected
                    ? 'bg-[rgba(250,249,245,0.08)] border border-[rgba(250,249,245,0.08)]'
                    : 'hover:bg-[rgba(250,249,245,0.04)] border border-transparent'
                }`}
                title={item.command}
              >
                <div className={`text-[11px] font-mono truncate ${isSelected ? 'text-[#e8e4dc]' : 'text-[#a09d96]'}`}>
                  {item.command}
                </div>
                <div className="text-[10px] text-[#6c6a64] mt-0.5 truncate">
                  {item.agentName ? `subagent · ${item.agentName} · ` : ''}{new Date(item.timestamp).toLocaleTimeString()} · #{index + 1}
                </div>
              </button>
            );
          })}
        </div>
      </div>
      <div className="w-2/3 min-w-0 h-full flex flex-col">
        {selectedItem ? (
          <>
            <div className="flex-shrink-0 p-3 border-b border-[rgba(250,249,245,0.05)]">
              <span className="text-[10px] text-[#6c6a64] uppercase tracking-[0.08em] font-semibold">
                {selectedItem.agentName ? `Subagent · ${selectedItem.agentName} · command` : 'Command'}
              </span>
              <pre className="mt-1 text-[12px] font-mono whitespace-pre-wrap break-all text-[#e8e4dc]">
                {selectedItem.command}
              </pre>
            </div>
            <div className="flex-1 min-h-0 overflow-auto">
              <pre className="p-3 text-[12px] font-mono whitespace-pre-wrap break-all text-[#a09d96]">
                {selectedItem.output}
              </pre>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center p-6 text-center">
            <p className="text-[13px] text-[#6c6a64]">Select a command to view its output.</p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Shared sub-components
   ──────────────────────────────────────────────────────────── */

function SectionHeader({ label }: { label: string }) {
  return (
    <div className="px-1 py-1 text-[10px] font-semibold text-[#6c6a64] uppercase tracking-[0.08em]">
      {label}
    </div>
  );
}

function Badge({ count }: { count: number }) {
  return (
    <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-[rgba(193,95,60,0.15)] text-[#C15F3C] text-[10px] font-medium tabular-nums">
      {count}
    </span>
  );
}

function Dot() {
  return (
    <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C]" aria-hidden="true" />
  );
}

function InspectorRow({
  icon,
  label,
  stat,
  badge,
  dot,
  chevron,
  muted,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  stat?: React.ReactNode;
  badge?: number | string;
  dot?: boolean;
  chevron?: boolean;
  muted?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center justify-between gap-2 px-2 py-[6px] rounded-lg text-left transition-all duration-150 ${
        muted ? 'opacity-50 cursor-default' : 'hover:bg-[rgba(250,249,245,0.04)]'
      }`}
      disabled={muted}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-4 h-4 flex items-center justify-center text-[#6c6a64]">{icon}</span>
        <span className={`text-[12px] truncate ${muted ? 'text-[#6c6a64]' : 'text-[#a09d96]'}`}>{label}</span>
      </div>
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {stat}
        {badge !== undefined && typeof badge === 'number' && badge > 0 && <Badge count={badge} />}
        {badge !== undefined && typeof badge === 'string' && (
          <span className="inline-flex items-center px-1.5 h-[18px] rounded bg-[rgba(122,192,144,0.15)] text-[#7AC090] text-[10px] font-medium">
            {badge}
          </span>
        )}
        {dot && <Dot />}
        {chevron && (
          <svg className="w-3 h-3 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
          </svg>
        )}
      </div>
    </button>
  );
}

/**
 * Turn a git remote into a browsable https URL.
 *
 * Previously this only matched github.com (ssh or https) and returned null for
 * everything else, which silently hid the remote row for GitLab, Bitbucket,
 * Azure DevOps, and self-hosted forges. Any http(s)-reachable host now resolves.
 */
export function normalizeGitRemoteUrl(remote: string): string | null {
  const trimmed = (remote || '').trim();
  if (!trimmed) return null;

  // scp-style: git@host:owner/repo(.git)
  const scpMatch = trimmed.match(/^[\w.-]+@([^:/]+):(.+?)(?:\.git)?\/?$/);
  if (scpMatch) {
    const [, host, path] = scpMatch;
    return `https://${host}/${path}`;
  }

  // ssh:// / git:// / http(s):// — normalise scheme and strip credentials.
  const urlMatch = trimmed.match(/^(?:ssh|git|https?):\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/);
  if (urlMatch) {
    const [, hostWithPort, path] = urlMatch;
    // Drop an ssh port (host:22) — it is not valid in an https URL.
    const host = hostWithPort.replace(/:\d+$/, '');
    if (!host) return null;
    return `https://${host}/${path}`;
  }

  return null;
}

/** Human label for the remote row, e.g. "Open on GitHub". */
export function gitRemoteLabel(url: string | null): string {
  if (!url) return 'Open remote';
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'Open remote';
  }
  if (host.endsWith('github.com')) return 'Open on GitHub';
  if (host.endsWith('gitlab.com')) return 'Open on GitLab';
  if (host.endsWith('bitbucket.org')) return 'Open on Bitbucket';
  if (host.endsWith('dev.azure.com') || host.endsWith('visualstudio.com')) {
    return 'Open on Azure DevOps';
  }
  // Self-hosted forge — show the host so the row is still meaningful.
  return `Open on ${host.replace(/^www\./, '')}`;
}

/* ── Icons ─────────────────────────────────────────────── */

function TerminalIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 9l3 3-3 3m5 0h6" />
      <rect x="2" y="4" width="20" height="16" rx="2" />
    </svg>
  );
}

function ChangesIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
    </svg>
  );
}

function MonitorIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  );
}

function BranchIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
    </svg>
  );
}

function CommitIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <circle cx="12" cy="12" r="3" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v6m0 6v6" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" />
    </svg>
  );
}

function PlanIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
    </svg>
  );
}

function SourcesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
    </svg>
  );
}
