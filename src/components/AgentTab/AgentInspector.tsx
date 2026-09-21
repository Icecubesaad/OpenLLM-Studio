import { useEffect, useState, useMemo, useCallback, useImperativeHandle, forwardRef, useRef } from 'react';
import { GitStatusCard } from './GitStatusCard';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { SkillsPanel, SkillsIcon } from './SkillsPanel';
import { RulesPanel, RulesIcon } from './RulesPanel';
import { MemoryPanel, MemoryIcon } from './MemoryPanel';
import { ModelMetricsPanel, MetricsIcon } from './ModelMetricsPanel';
import { PlanPanel } from './PlanPanel';
import { TasksPanel } from './TasksPanel';
import { DatabasePanel } from './DatabasePanel';
import { SubagentsPanel } from './SubagentsPanel';
import { McpPanel, McpIcon } from './McpPanel';
import { DocumentViewer, type DocTab } from './DocumentViewer';
import { readWorkspaceFile, runGitCommand, mcpListServers, listWorkspaceFiles } from '../../lib/coding/tauri';
import { parseGitBranch } from '../../lib/coding/gitTools';
import type { InspectorView, PendingEdit, CommandHistoryItem } from '../../lib/coding/types';
import type { PlanState } from '../../lib/coding/agentRunner';

export type { InspectorView };

export interface AgentInspectorHandle {
  openView: (view: InspectorView) => void;
  openDoc: (path: string, content?: string) => void;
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
  /** Called after a successful branch checkout from the inspector cards or the
   *  Git panel so the parent can sync its branch pill + bump gitRefreshKey.
   *  Without this the composer's branch pill goes stale after an inspector
   *  checkout (parent notify was missing). */
  onBranchChange?: (branch: string) => void;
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
  /** Codex-like drill-in: open a file document tab (used by SubagentsPanel file rows). */
  onOpenFile?: (path: string) => void;
}

function viewTitle(view: InspectorView): string {
  switch (view.type) {
    case 'git':
      return 'Git tools';
    case 'environment':
      return 'Inspector';
    case 'review':
      return 'Review';
    case 'plan':
      return 'Goal & Plan';
    case 'tasks':
      return 'Tasks';
    case 'subagents':
      return 'Subagents';
    case 'mcp':
      return 'MCP servers';
    case 'sources':
      return 'Context files';
    case 'skills':
      return 'Skills';
    case 'rules':
      return 'Rules';
    case 'memory':
      return 'Memory';
    case 'file':
      return view.path.split(/[\\/]/).pop() || view.path;
    case 'diff':
      return `Diff: ${view.path.split(/[\\/]/).pop() || view.path}`;
    case 'command':
      return 'Command';
    case 'database':
      return 'Database';
    case 'metrics':
      return 'Model metrics';
    default:
      return 'Inspector';
  }
}

const EMPTY_PENDING_EDITS: PendingEdit[] = [];
const EMPTY_TURN: PendingEdit[] = [];

export const AgentInspector = forwardRef<AgentInspectorHandle, AgentInspectorProps>(
  function AgentInspector(
    {
      view: controlledView,
      defaultView,
      workspaceRoot,
      pendingEdits: pendingEditsProp,
      turnChanges: turnChangesProp,
      branchName,
      contextFiles,
      onRemoveContextFile,
      onAddContextFile,
      onViewChange,
      onClose,
      onRejectEdit,
      onRefreshEdits,
      onUndoAll,
      planRefreshKey,
      plan,
      commandHistory,
      onClearCommandBadge,
      onOpenGitDiff,
      gitRefreshKey,
      onBranchChange,
      disabledSkillIds: disabledSkillIdsProp,
      onDisabledSkillsChange,
      activeSessionId,
      skillRefreshKey,
      onBrowseGlobalSkills,
      onNewSkill,
      selectedModel,
      onOpenMcpPage,
      onOpenFile: onOpenFileProp,
      mcpRefreshKey,
    },
    ref
  ) {
    const pendingEdits = pendingEditsProp ?? EMPTY_PENDING_EDITS;
    const turnChanges = turnChangesProp ?? EMPTY_TURN;
    const reviewItems = useMemo(() => {
      const byPath = new Map<string, PendingEdit>();
      const caseInsensitive = /^[A-Za-z]:[\\/]/.test(workspaceRoot);
      const identity = (path: string) => {
        const normalized = path.replace(/\\/g, '/');
        return caseInsensitive ? normalized.toLowerCase() : normalized;
      };
      for (const e of turnChanges) {
        byPath.set(identity(e.path), e);
      }
      for (const e of pendingEdits) {
        byPath.set(identity(e.path), e);
      }
      return Array.from(byPath.values());
    }, [pendingEdits, turnChanges, workspaceRoot]);

    // ─── Mode: 'rest' (Document Viewer, Image 2) vs 'cards' (Image 1) vs 'detail' ───
    // A non-file defaultView (diff/command/review/…) must open in the active
    // inspector — rest mode can only render file documents.
    const [inspectorMode, setInspectorMode] = useState<'rest' | 'cards' | 'detail'>(() =>
      defaultView && defaultView.type !== 'file' ? 'detail' : 'rest'
    );
    const [internalView, setInternalView] = useState<InspectorView>(defaultView ?? { type: 'environment' });

    // Document Tabs state for Rest Mode.
    // A file-typed defaultView opens as the first document tab — otherwise
    // rest mode would boot to an empty state despite being asked to show a file.
    const [docTabs, setDocTabs] = useState<DocTab[]>(() => {
      if (defaultView?.type !== 'file') return [];
      const normalized = defaultView.path.replace(/\\/g, '/');
      return [{
        path: normalized,
        title: normalized.split('/').pop() || normalized,
        content: defaultView.content,
      }];
    });
    const [activeDocPath, setActiveDocPath] = useState<string | null>(
      () => (defaultView?.type === 'file' ? defaultView.path.replace(/\\/g, '/') : null)
    );
    const seededWorkspaceRef = useRef<string | null>(null);

    // Seed document tabs for each workspace. Clear the prior workspace first
    useEffect(() => {
      if (!workspaceRoot) {
        seededWorkspaceRef.current = null;
        setDocTabs([]);
        setActiveDocPath(null);
        return;
      }

      const previousWorkspace = seededWorkspaceRef.current;
      seededWorkspaceRef.current = workspaceRoot;
      if (previousWorkspace !== null && previousWorkspace !== workspaceRoot) {
        // Tabs contain relative paths and optional cached content. Carrying them
        // across roots can display project A's file while labeling it project B.
        setDocTabs([]);
        setActiveDocPath(null);
      }

      let cancelled = false;
      (async () => {
        try {
          const initialTabs: DocTab[] = [];
          // 1. Check for docs in docs/ folder
          try {
            const docFiles = await listWorkspaceFiles('docs', workspaceRoot);
            const mdDocs = docFiles.filter((f) => f.type !== 'directory' && /\.md$/i.test(f.name));
            for (const doc of mdDocs.slice(0, 3)) {
              initialTabs.push({
                path: `docs/${doc.name}`,
                title: doc.name.length > 20 ? doc.name.slice(0, 18) + '…' : doc.name,
              });
            }
          } catch {
            // docs/ folder not found or not readable
          }

          // 2. Check root files (README.md, etc.)
          if (initialTabs.length === 0) {
            try {
              const rootFiles = await listWorkspaceFiles('', workspaceRoot);
              const readme = rootFiles.find((f) => /^readme\.md$/i.test(f.name));
              if (readme) {
                initialTabs.push({ path: readme.name, title: readme.name });
              } else {
                const rootMd = rootFiles.filter((f) => f.type !== 'directory' && /\.md$/i.test(f.name));
                for (const doc of rootMd.slice(0, 2)) {
                  initialTabs.push({ path: doc.name, title: doc.name });
                }
              }
            } catch {
              // root read error
            }
          }

          if (!cancelled && initialTabs.length > 0) {
            setDocTabs((current) => {
              const existing = new Set(current.map((tab) => tab.path));
              return [...current, ...initialTabs.filter((tab) => !existing.has(tab.path))];
            });
            // Preserve an explicitly opened/default file; otherwise focus the
            // most relevant discovered document.
            setActiveDocPath((current) => current ?? initialTabs[initialTabs.length - 1].path);
          }
        } catch {
          // ignore
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [workspaceRoot]);

    const handleOpenDoc = useCallback((path: string, content?: string) => {
      const normalized = path.replace(/\\/g, '/');
      const title = normalized.split('/').pop() || normalized;
      setDocTabs((prev) => {
        const existing = prev.find((t) => t.path === normalized);
        if (existing) {
          if (content !== undefined) {
            return prev.map((t) => (t.path === normalized ? { ...t, content } : t));
          }
          return prev;
        }
        return [...prev, { path: normalized, title, content }];
      });
      setActiveDocPath(normalized);
      setInspectorMode('rest');
    }, []);

    // Codex-like drill-in for subagent files-read rows: open as a doc tab.
    // Falls back to the parent's opener when provided (AgentTab routes it to
    // the editor); otherwise opens inside the inspector itself.
    const handleSubagentOpenFile = useCallback(
      (path: string) => {
        if (onOpenFileProp) {
          onOpenFileProp(path);
        } else {
          handleOpenDoc(path);
        }
      },
      [onOpenFileProp, handleOpenDoc]
    );

    const handleCloseDocTab = useCallback((path: string) => {
      setDocTabs((prev) => {
        const next = prev.filter((t) => t.path !== path);
        if (activeDocPath === path) {
          const nextActive = next.length > 0 ? next[next.length - 1].path : null;
          setActiveDocPath(nextActive);
        }
        return next;
      });
    }, [activeDocPath]);

    const [internalDisabledSkillIds, setInternalDisabledSkillIds] = useState<Set<string>>(new Set());
    const disabledSkillIds = disabledSkillIdsProp
      ? new Set(disabledSkillIdsProp)
      : internalDisabledSkillIds;
    const setDisabledSkillIds = disabledSkillIdsProp
      ? (updater: (prev: Set<string>) => Set<string>) =>
          onDisabledSkillsChange?.(Array.from(updater(disabledSkillIds)))
      : setInternalDisabledSkillIds;

    const view = controlledView ?? internalView;

    const sessionCommandHistory = useMemo(() => {
      if (!activeSessionId) return commandHistory ?? [];
      return (commandHistory ?? []).filter((item) => item.sessionId === activeSessionId);
    }, [activeSessionId, commandHistory]);

    // Navigation history stack
    const [viewHistory, setViewHistory] = useState<InspectorView[]>([]);
    const prevViewRef = useRef<InspectorView | null>(null);
    const internalNavRef = useRef(false);

    // Sync external view changes
    useEffect(() => {
      if (controlledView) {
        if (controlledView.type === 'file') {
          handleOpenDoc(controlledView.path, controlledView.content);
          return;
        }
        // Opening the command view is the badge's acknowledgement — the count
        // is per-session and already reset on session switch upstream, so the
        // badge must not survive the user actually reading the output.
        if (controlledView.type === 'command') {
          onClearCommandBadge?.();
        }
        if (controlledView.type === 'environment') {
          // If explicitly set to environment, switch to cards
          setInspectorMode('cards');
        } else {
          setInspectorMode('detail');
        }
      }
    }, [controlledView, handleOpenDoc, onClearCommandBadge]);

    // Doc tabs may carry cached file content (via openDoc path+content). A git
    // event (commit/checkout/pull/push) can change what's on disk, so drop the
    // cached bodies and let DocumentViewer re-read from the workspace.
    useEffect(() => {
      if (gitRefreshKey === undefined) return;
      setDocTabs((prev) => {
        if (prev.every((t) => t.content === undefined)) return prev;
        return prev.map((t) => ({ ...t, content: undefined }));
      });
    }, [gitRefreshKey]);

    useEffect(() => {
      if (internalNavRef.current) {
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
        if (next.type === 'file') {
          handleOpenDoc(next.path, next.content);
          return;
        }
        setViewHistory((prev) => [...prev, internalView]);
        setInternalView(next);
        setInspectorMode(next.type === 'environment' ? 'cards' : 'detail');
        internalNavRef.current = true;
        onViewChange?.(next);
      },
      openDoc: (path: string, content?: string) => {
        handleOpenDoc(path, content);
      },
    }));

    const handleViewChange = (next: InspectorView) => {
      if (next.type === 'file') {
        handleOpenDoc(next.path, next.content);
        return;
      }
      setViewHistory((prev) => [...prev, view]);
      setInternalView(next);
      setInspectorMode(next.type === 'environment' ? 'cards' : 'detail');
      internalNavRef.current = true;
      onViewChange?.(next);
    };

    const handleBack = () => {
      internalNavRef.current = true;
      if (viewHistory.length > 0) {
        const prev = viewHistory[viewHistory.length - 1];
        setViewHistory((hist) => hist.slice(0, -1));
        setInternalView(prev);
        setInspectorMode(prev.type === 'environment' ? 'cards' : 'detail');
        onViewChange?.(prev);
      } else {
        setInternalView({ type: 'environment' });
        setInspectorMode('cards');
        onViewChange?.({ type: 'environment' });
      }
    };

    const handleOpenGitDiff = useCallback((path: string) => {
      handleViewChange({ type: 'diff', path });
      onOpenGitDiff?.(path);
    }, [onOpenGitDiff]);

    // Diff resolution logic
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

          const gitPath = 'oldPath' in view && view.oldPath ? view.oldPath : view.path;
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

      return () => {
        cancelled = true;
      };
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

    const projectName = useMemo(() => {
      if (!workspaceRoot) return 'OPENLLM';
      const clean = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      return clean.split('/').pop() || 'OPENLLM';
    }, [workspaceRoot]);

    return (
      <div className="w-full h-full min-w-0 flex flex-col bg-[#111110] text-[#faf9f5] pointer-events-auto overflow-hidden">
        {/* ─── Mode 1: Rest Position (Document Viewer, Image 2) ─── */}
        {inspectorMode === 'rest' && (
          <DocumentViewer
            workspaceRoot={workspaceRoot}
            projectName={projectName}
            tabs={docTabs}
            activeTabPath={activeDocPath}
            onSelectTab={setActiveDocPath}
            onCloseTab={handleCloseDocTab}
            onOpenDoc={handleOpenDoc}
            onOpenInspector={() => setInspectorMode('cards')}
            onAddContextFile={onAddContextFile}
          />
        )}

        {/* ─── Mode 2 & 3: Active Inspector Cards / Detail View (Image 1) ─── */}
        {inspectorMode !== 'rest' && (
          <div className="w-full h-full flex flex-col min-h-0 overflow-hidden">
            {/* Header bar */}
            <div className="flex items-center justify-between px-3 h-10 flex-shrink-0 border-b border-[rgba(250,249,245,0.06)] bg-[#0e0e0d] min-w-0">
              {inspectorMode === 'detail' && view.type !== 'environment' ? (
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={handleBack}
                    className="p-1 rounded-md text-[#8a8880] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
                    title="Back to Overview"
                    aria-label="Back to overview"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                    </svg>
                  </button>
                  <span className="text-[12px] font-medium text-[#e8e4dc] truncate">{viewTitle(view)}</span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-semibold text-[#e8e4dc]">{viewTitle(view)}</span>
                </div>
              )}

              <div className="flex items-center gap-1">
                {/* Switch back to Document / Rest View button */}
                <button
                  type="button"
                  onClick={() => setInspectorMode('rest')}
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[#8a8880] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.04)] transition-colors mr-1"
                  title="Switch to Document View (Rest Position)"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  <span>Docs</span>
                </button>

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

            {/* Inspector Cards Overview (Image 1) */}
            {inspectorMode === 'cards' && (
              <div className="flex-1 min-h-0 min-w-0 overflow-y-auto p-3 space-y-3">
                <AgentInspectorCards
                  workspaceRoot={workspaceRoot}
                  branchName={branchName}
                  pendingEdits={pendingEdits}
                  reviewItems={reviewItems}
                  plan={plan}
                  contextFiles={contextFiles}
                  mcpRefreshKey={mcpRefreshKey}
                  gitRefreshKey={gitRefreshKey}
                  onBranchChange={onBranchChange}
                  onViewChange={handleViewChange}
                />
              </div>
            )}

            {/* Detailed Subviews */}
            {inspectorMode === 'detail' && (
              <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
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
                    <SubagentsPanel sessionId={activeSessionId} onOpenFile={handleSubagentOpenFile} />
                  </div>
                )}

                {view.type === 'mcp' && (
                  <div className="h-full overflow-hidden">
                    <McpPanel
                      onOpenMcpPage={onOpenMcpPage}
                      refreshKey={mcpRefreshKey}
                      workspaceRoot={workspaceRoot}
                    />
                  </div>
                )}

                {view.type === 'sources' && (
                  <div className="h-full overflow-hidden">
                    <SourcesPanel
                      workspaceRoot={workspaceRoot}
                      contextFiles={contextFiles ?? []}
                      onRemoveContextFile={onRemoveContextFile}
                      onAddContextFile={onAddContextFile}
                    />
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

                {view.type === 'database' && (
                  <DatabasePanel
                    workspaceRoot={workspaceRoot}
                    activeSessionId={activeSessionId && !activeSessionId.startsWith('temp-') ? activeSessionId : null}
                  />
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

                {view.type === 'metrics' && (
                  <div className="h-full overflow-hidden">
                    <ModelMetricsPanel />
                  </div>
                )}

                {view.type === 'git' && (
                  <div className="h-full p-2 overflow-y-auto">
                    <GitStatusCard workspaceRoot={workspaceRoot} onOpenDiff={handleOpenGitDiff} gitRefreshKey={gitRefreshKey} onBranchChange={onBranchChange} />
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
                      <div className="text-[12px] text-[#6c6a64]">No diff available for {view.path}.</div>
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
            )}
          </div>
        )}
      </div>
    );
  }
);

/* ────────────────────────────────────────────────────────────
   Agent Inspector Cards — Image 1 Design Implementation
   ──────────────────────────────────────────────────────────── */

function AgentInspectorCards({
  workspaceRoot,
  branchName: branchNameProp,
  pendingEdits,
  plan,
  contextFiles,
  reviewItems = [],
  mcpRefreshKey,
  gitRefreshKey,
  onBranchChange,
  onViewChange,
}: {
  workspaceRoot: string;
  branchName?: string;
  pendingEdits: PendingEdit[];
  reviewItems?: PendingEdit[];
  plan?: PlanState | null;
  contextFiles?: string[];
  mcpRefreshKey?: number;
  gitRefreshKey?: number;
  onBranchChange?: (branch: string) => void;
  onViewChange: (view: InspectorView) => void;
}) {
  const [branches, setBranches] = useState<string[]>([]);
  const [currentBranch, setCurrentBranch] = useState(branchNameProp || 'main');
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [mcpRunningCount, setMcpRunningCount] = useState(0);
  const [mcpToolCount, setMcpToolCount] = useState(0);
  const [completedStepsOpen, setCompletedStepsOpen] = useState(false);
  const [gitStat, setGitStat] = useState<{ added: number; removed: number } | null>(null);

  // Sync with incoming branchName prop
  useEffect(() => {
    if (branchNameProp) setCurrentBranch(branchNameProp);
  }, [branchNameProp]);

  // Load workspace git diff shortstat for uncommitted edits
  useEffect(() => {
    if (!workspaceRoot) return;
    let cancelled = false;
    runGitCommand(workspaceRoot, ['diff', '--shortstat'])
      .then((out) => {
        if (cancelled) return;
        const addMatch = out.match(/(\d+)\s+insertion/);
        const delMatch = out.match(/(\d+)\s+deletion/);
        const added = addMatch ? parseInt(addMatch[1], 10) : 0;
        const removed = delMatch ? parseInt(delMatch[1], 10) : 0;
        setGitStat({ added, removed });
      })
      .catch(() => {
        if (!cancelled) setGitStat(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot, pendingEdits, reviewItems, gitRefreshKey]);

  const itemsToCount = reviewItems.length > 0 ? reviewItems : pendingEdits;
  const editsAdded = itemsToCount.reduce((sum, e) => sum + (e.addedLines || 0), 0);
  const editsRemoved = itemsToCount.reduce((sum, e) => sum + (e.removedLines || 0), 0);
  const totalAdded = editsAdded > 0 ? editsAdded : (gitStat?.added ?? 0);
  const totalRemoved = editsRemoved > 0 ? editsRemoved : (gitStat?.removed ?? 0);

  // Load branches
  useEffect(() => {
    if (!workspaceRoot) return;
    let cancelled = false;
    runGitCommand(workspaceRoot, ['branch', '--list'])
      .then((out) => {
        if (cancelled) return;
        const parsed = parseGitBranch(out);
        if (parsed.current) setCurrentBranch(parsed.current);
        setBranches(parsed.branches.map((b) => b.name));
      })
      .catch(() => {
        if (!cancelled) {
          setCurrentBranch(branchNameProp || 'main');
          setBranches(['main']);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot, branchNameProp, gitRefreshKey]);

  // Load MCP status
  useEffect(() => {
    let cancelled = false;
    if (!workspaceRoot) return () => { cancelled = true; };
    mcpListServers(workspaceRoot)
      .then((servers) => {
        if (cancelled) return;
        const running = servers.filter((s) => s.running);
        setMcpRunningCount(running.length);
        setMcpToolCount(running.reduce((sum, s) => sum + (s.tool_count || 0), 0));
      })
      .catch(() => {
        if (!cancelled) {
          setMcpRunningCount(0);
          setMcpToolCount(0);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot, mcpRefreshKey]);

  const steps = plan?.steps ?? [];
  const completedSteps = steps.filter((s) => s.done);
  const activeStep = steps.find((s) => !s.done && s.inProgress) || steps.find((s) => !s.done);
  const totalStepsCount = steps.length;
  const completedCount = completedSteps.length;
  const isGoalCompleted = plan?.status === 'completed' || (totalStepsCount > 0 && completedCount === totalStepsCount);

  return (
    <div className="space-y-3">
      {/* ─── Card 1: Git tools (Real Data) ─── */}
      <div className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#161614] overflow-hidden p-3 shadow-sm">
        <div className="flex items-center justify-between pb-2 border-b border-[rgba(250,249,245,0.04)] mb-2">
          <span className="flex items-center gap-2"><span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#C15F3C]">git</span><span className="text-[12px] font-semibold text-[#e8e4dc]">Git tools</span></span>
          <div className="flex items-center gap-1 text-[#6c6a64]">
            <button
              type="button"
              onClick={() => onViewChange({ type: 'git' })}
              className="p-0.5 rounded hover:text-[#a09d96] transition-colors"
              title="Git options"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <circle cx="5" cy="12" r="1" />
                <circle cx="12" cy="12" r="1" />
                <circle cx="19" cy="12" r="1" />
              </svg>
            </button>
          </div>
        </div>

        <div className="space-y-1">
          {/* Changes row */}
          <button
            type="button"
            onClick={() => onViewChange({ type: 'review' })}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left hover:bg-[rgba(250,249,245,0.04)] transition-colors group"
          >
            <div className="flex items-center gap-2">
              <svg className="w-4 h-4 text-[#8a8880] group-hover:text-[#faf9f5] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <span className="text-[12px] text-[#dedbd2]">Changes</span>
            </div>
            <span className="text-[11px] font-mono tabular-nums">
              <span className="text-[#7AC090]">+{totalAdded.toLocaleString()}</span>{' '}
              <span className="text-[#E07070]">-{totalRemoved.toLocaleString()}</span>
            </span>
          </button>

          {/* Branch row */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setBranchDropdownOpen(!branchDropdownOpen)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left hover:bg-[rgba(250,249,245,0.04)] transition-colors group"
            >
              <div className="flex items-center gap-2">
                <svg className="w-4 h-4 text-[#8a8880] group-hover:text-[#faf9f5] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
                </svg>
                <span className="text-[12px] text-[#dedbd2] truncate">{currentBranch}</span>
              </div>
              <svg className="w-3.5 h-3.5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {branchDropdownOpen && (
              <div className="absolute left-0 right-0 top-8 z-30 bg-[#1a1a18] border border-[rgba(250,249,245,0.10)] rounded-lg shadow-xl py-1 max-h-48 overflow-y-auto">
                {branches.map((b) => (
                  <button
                    key={b}
                    onClick={async () => {
                      setBranchDropdownOpen(false);
                      setBranchError(null);
                      try {
                        // Only reflect the new branch after git confirms it.
                        // Updating optimistically made the card show a branch
                        // the repo was never actually on (e.g. dirty tree).
                        await runGitCommand(workspaceRoot, ['checkout', b]);
                        setCurrentBranch(b);
                        // Notify the parent so the composer's branch pill syncs
                        // and gitRefreshKey bumps (stale-pill fix).
                        onBranchChange?.(b);
                      } catch (err) {
                        setBranchError(
                          `Could not switch to ${b}: ${err instanceof Error ? err.message : String(err)}`,
                        );
                      }
                    }}
                    className={`w-full text-left px-3 py-1.5 text-[12px] truncate hover:bg-[rgba(250,249,245,0.06)] ${
                      b === currentBranch ? 'text-[#C15F3C] font-medium' : 'text-[#a09d96]'
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Commit or push row */}
          <button
            type="button"
            onClick={() => onViewChange({ type: 'git' })}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[rgba(250,249,245,0.04)] transition-colors group"
          >
            <svg className="w-4 h-4 text-[#8a8880] group-hover:text-[#faf9f5] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <circle cx="12" cy="12" r="3" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v6m0 6v6" />
            </svg>
            <span className="text-[12px] text-[#dedbd2]">Commit or push</span>
          </button>

          {branchError && (
            <p role="alert" className="px-2.5 py-1.5 text-[11px] text-[#E07070] leading-relaxed">
              {branchError}
            </p>
          )}
        </div>
      </div>

      {/* ─── Card 2: Goal (Real Data) ─── */}
      <div className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#161614] overflow-hidden p-3 shadow-sm">
        <div className="flex items-center justify-between pb-2 border-b border-[rgba(250,249,245,0.04)] mb-2.5">
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-2"><span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#C15F3C]">plan</span><span className="text-[12px] font-semibold text-[#e8e4dc]">Goal</span></span>
            {totalStepsCount > 0 && (
              <span className={`text-[11px] font-mono px-1.5 py-0.5 rounded ${
                isGoalCompleted
                  ? 'text-[#7AC090] bg-[rgba(122,192,144,0.1)]'
                  : 'text-[#C15F3C] bg-[rgba(193,95,60,0.1)]'
              }`}>
                {completedCount}/{totalStepsCount}
              </span>
            )}
          </div>
          {isGoalCompleted ? (
            <svg className="w-3.5 h-3.5 text-[#7AC090]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          ) : (
            <button
              type="button"
              onClick={() => onViewChange({ type: 'tasks' })}
              className="p-0.5 rounded text-[#6c6a64] hover:text-[#a09d96] transition-colors"
              title="View Tasks"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>
          )}
        </div>

        {totalStepsCount > 0 ? (
          <div className="space-y-2.5">
            {plan?.goal && (
              <div className="text-[12px] font-medium text-[#e8e4dc] leading-snug">
                {plan.goal}
              </div>
            )}
            <div className="space-y-2">
              {steps.slice(0, 4).map((step, idx) => (
                <div
                  key={step.description || idx}
                  onClick={() => onViewChange({ type: 'tasks' })}
                  className="flex items-start justify-between gap-2.5 text-[12px] cursor-pointer hover:opacity-90 transition-opacity"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-mono shrink-0 mt-0.5 ${
                      step.done
                        ? 'border border-[#7AC090]/40 text-[#7AC090] bg-[#7AC090]/10'
                        : 'border border-[rgba(250,249,245,0.2)] text-[#8a8880]'
                    }`}>
                      {idx + 1}
                    </span>
                    <span className={`leading-snug text-[11.5px] line-clamp-2 ${
                      step.done ? 'text-[#6c6a64] line-through' : 'text-[#dedbd2]'
                    }`}>
                      {step.description}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-[#6c6a64] shrink-0 tabular-nums">
                    {step.done ? 'done' : 'pending'}
                  </span>
                </div>
              ))}
              {steps.length > 4 && (
                <button
                  type="button"
                  onClick={() => onViewChange({ type: 'tasks' })}
                  className="w-full text-left text-[11px] text-[#8a8880] hover:text-[#faf9f5] transition-colors pt-1"
                >
                  +{steps.length - 4} more steps…
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="py-2 text-center">
            <div className="text-[12px] text-[#8a8880] mb-0.5">No active goal</div>
            <p className="text-[11px] text-[#6c6a64] mb-2 leading-relaxed">
              When the agent creates a goal or task checklist, it appears here.
            </p>
            <button
              type="button"
              onClick={() => onViewChange({ type: 'tasks' })}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-[rgba(250,249,245,0.06)] text-[#dedbd2] hover:bg-[rgba(250,249,245,0.1)] transition-colors"
            >
              Open Tasks
            </button>
          </div>
        )}
      </div>

      {/* ─── Card 3: Progress (Real Data) ─── */}
      <div className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#161614] overflow-hidden p-3 shadow-sm">
        <div className="flex items-center justify-between pb-2 border-b border-[rgba(250,249,245,0.04)] mb-2">
          <span className="flex items-center gap-2"><span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#C15F3C]">todo</span><span className="text-[12px] font-semibold text-[#e8e4dc]">Progress</span></span>
          <span className="text-[11px] font-mono text-[#8a8880]">
            {completedCount}/{totalStepsCount}
          </span>
        </div>

        {totalStepsCount > 0 ? (
          <div className="space-y-2">
            {/* Completed collapsible toggle if any */}
            {completedSteps.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setCompletedStepsOpen(!completedStepsOpen)}
                  className="flex items-center gap-1.5 text-[11px] text-[#6c6a64] hover:text-[#a09d96] transition-colors"
                >
                  <svg
                    className={`w-3 h-3 transition-transform duration-150 ${completedStepsOpen ? 'rotate-90' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    strokeWidth={2}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                  <span>{completedSteps.length} completed</span>
                </button>

                {completedStepsOpen && (
                  <div className="pl-4 space-y-1.5 border-l border-[rgba(250,249,245,0.06)] ml-1.5 py-1">
                    {completedSteps.map((step, sIdx) => (
                      <div key={step.description || sIdx} className="flex items-center gap-1.5 text-[11px] text-[#6c6a64] line-through">
                        <svg className="w-3 h-3 text-[#7AC090] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                        <span className="truncate">{step.description}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Active in-progress task */}
            {activeStep && (
              <div className="flex items-start gap-2 text-[11.5px] text-[#e8e4dc] leading-relaxed">
                <svg className="w-3.5 h-3.5 text-[#C15F3C] shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5-5 5M6 7l5 5-5 5" />
                </svg>
                <span className="line-clamp-2">
                  {activeStep.description}
                </span>
              </div>
            )}

            {/* If all completed */}
            {!activeStep && completedSteps.length > 0 && (
              <div className="flex items-center gap-2 text-[11px] text-[#7AC090] py-1">
                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
                <span>All {totalStepsCount} tasks completed</span>
              </div>
            )}
          </div>
        ) : (
          <div className="py-3 text-center">
            <div className="text-[12px] text-[#8a8880] mb-0.5">No task in progress</div>
            <p className="text-[11px] text-[#6c6a64] leading-relaxed">
              Step-by-step progress appears here once the agent starts working through a checklist.
            </p>
          </div>
        )}
      </div>

      {/* ─── Extra Inspector Shortcuts (MCP, Skills, Memory, Sources) ─── */}
      <div className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#161614] p-2 space-y-0.5">
        <InspectorRow
          icon={<SourcesIcon className="w-4 h-4" />}
          label="Context files"
          badge={(contextFiles?.length ?? 0) > 0 ? contextFiles!.length : undefined}
          onClick={() => onViewChange({ type: 'sources' })}
        />
        <InspectorRow
          icon={<SkillsIcon className="w-4 h-4" />}
          label="Available skills"
          onClick={() => onViewChange({ type: 'skills' })}
        />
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
        <InspectorRow
          icon={<RulesIcon className="w-4 h-4" />}
          label="Project rules"
          onClick={() => onViewChange({ type: 'rules' })}
        />
        <InspectorRow
          icon={<MemoryIcon className="w-4 h-4" />}
          label="Project memory"
          onClick={() => onViewChange({ type: 'memory' })}
        />
        <InspectorRow
          icon={<MetricsIcon className="w-4 h-4" />}
          label="Model metrics"
          onClick={() => onViewChange({ type: 'metrics' })}
        />
      </div>
    </div>
  );
}

/* ─── Helper Row ────────────────────────────────────────── */

function InspectorRow({
  icon,
  label,
  stat,
  badge,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  stat?: React.ReactNode;
  badge?: number | string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[rgba(250,249,245,0.04)] transition-colors group"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-4 h-4 flex items-center justify-center text-[#8a8880] group-hover:text-[#faf9f5] transition-colors">{icon}</span>
        <span className="text-[12px] text-[#dedbd2] truncate">{label}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {stat}
        {badge !== undefined && typeof badge === 'number' && badge > 0 && (
          <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-[rgba(193,95,60,0.15)] text-[#C15F3C] text-[10px] font-medium tabular-nums">
            {badge}
          </span>
        )}
      </div>
    </button>
  );
}

/* ────────────────────────────────────────────────────────────
   Sources Panel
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
  const files = contextFiles.filter((p) => {
    if (!p || typeof p !== 'string') return false;
    const base = p.split(/[\\/]/).pop() || '';
    if (!base || base.length < 2) return false;
    if (p.endsWith('/') || p.endsWith('\\')) return false;
    return true;
  });

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <SourcesIcon className="w-5 h-5 text-[#6c6a64]" />
        </div>
        <p className="text-[13px] text-[#a09d96] mb-1.5">No context files pinned</p>
        <p className="text-[11px] text-[#6c6a64] max-w-[200px] mb-3">
          Pin key workspace files to keep them in agent focus.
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
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[rgba(250,249,245,0.02)] border border-[rgba(250,249,245,0.04)] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
            >
              <span className="text-[12px] text-[#a09d96] truncate min-w-0" title={path}>
                {fileName}
              </span>
              <button
                type="button"
                onClick={() => onRemoveContextFile?.(path)}
                className="shrink-0 p-1 rounded-md text-[#6c6a64] hover:text-[#E07070] hover:bg-[rgba(224,112,112,0.08)] transition-colors"
                title={`Remove ${path}`}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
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
   Review Panel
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

  return (
    <div className="h-full min-w-0 overflow-y-auto">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.05)] min-w-0">
        <span className="text-[11px] text-[#a09d96]">Changes</span>
        <span className="text-[11px] font-mono tabular-nums">
          <span className="text-[#7AC090]">+{totalAdded.toLocaleString()}</span>{' '}
          <span className="text-[#E07070]">-{totalRemoved.toLocaleString()}</span>
        </span>
      </div>

      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.04)]">
        <button
          type="button"
          disabled={pendingEdits.length === 0}
          onClick={() => void onUndoAll?.()}
          className="flex-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg bg-[rgba(250,249,245,0.06)] text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.1)] border border-[rgba(250,249,245,0.08)] disabled:opacity-40 transition-colors"
        >
          Undo all
        </button>
        <button
          type="button"
          onClick={onRefreshEdits}
          className="p-1.5 rounded text-[#6c6a64] hover:text-[#a09d96] transition-colors"
          title="Refresh edits"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>
      </div>

      <div className="p-2 space-y-1">
        {pendingEdits.length === 0 && (
          <div className="flex flex-col items-center justify-center py-10 px-4 text-center">
            <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
              <svg className="w-5 h-5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <p className="text-[13px] text-[#a09d96] mb-1.5">No pending changes</p>
            <p className="text-[11px] text-[#6c6a64] max-w-[220px]">
              Files the agent edits in this chat show up here with their diffs, ready to review or undo.
            </p>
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
   Command History Panel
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
      <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <svg className="w-5 h-5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 9l3 3-3 3m5 0h3M4 5h16a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1z" />
          </svg>
        </div>
        <p className="text-[13px] text-[#a09d96] mb-1.5">No commands run yet</p>
        <p className="text-[11px] text-[#6c6a64] max-w-[220px]">
          Commands the agent runs in this chat are listed here with their full output.
        </p>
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
                  #{index + 1}
                </div>
              </button>
            );
          })}
        </div>
      </div>
      <div className="w-2/3 min-w-0 h-full flex flex-col">
        {selectedItem ? (
          <>
            <div className="shrink-0 p-3 border-b border-[rgba(250,249,245,0.05)]">
              <span className="text-[10px] text-[#6c6a64] uppercase tracking-[0.08em] font-semibold">
                Command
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
            <p className="text-[12px] text-[#6c6a64] max-w-[220px]">Select a command on the left to see its output.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function SourcesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
    </svg>
  );
}
