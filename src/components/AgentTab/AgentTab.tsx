import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { SessionSidebar, type AgentMode } from './SessionSidebar';
import { AgentWorkspace } from './AgentWorkspace';
import { AgentComposer } from './AgentComposer';
import { AgentChatPanel, type AgentChatPanelHandle, type AgentToolEvent } from '../CodingWindow/AgentChatPanel';
import { AgentInspector } from './AgentInspector';
import type { InspectorView } from '../../lib/coding/types';
import { TerminalPanel } from '../CodingWindow/TerminalPanel';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { useAppStore } from '../../store/appStore';
import { openFolderDialog, runGitCommand } from '../../lib/coding/tauri';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { PendingEdit, ChatSession } from '../../lib/coding/types';
import { listAgentSessions, createAgentSession, listProjects, upsertProject, renameAgentSession, deleteAgentSession } from '../../lib/coding/tauri';
import type { Project } from '../../lib/coding/tauri';
import { McpPage } from '../CodingWindow/McpPage';

interface AgentTabProps {
  workspaceRoot: string | null;
  categorizedModels: CategorizedModels;
}

export function AgentTab({ workspaceRoot, categorizedModels }: AgentTabProps) {
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
  const addToast = useAppStore((s) => s.addToast);
  const storeSelectedModel = useAppStore((s) => {
    const provider = s.wizardProvider;
    if (provider === 'openrouter') return s.openRouterModel;
    if (provider === 'claude') return s.claudeModel;
    return s.openAiModel;
  });

  const [agentMode, setAgentMode] = useState<AgentMode>('build');
  const [selectedModel, setSelectedModel] = useState<string>(storeSelectedModel);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [showTerminal, setShowTerminal] = useState(false);
  const terminalHeight = 220;
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const [selectedEditId, setSelectedEditId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [inspectorView, setInspectorView] = useState<InspectorView>({ type: 'environment' });
  // Dynamically-tracked context files for the Sources panel (UX plan §4A).
  // Populated from read_file / search_code tool events emitted by the chat panel.
  const [contextFiles, setContextFiles] = useState<string[]>([]);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [hasActiveConversation, setHasActiveConversation] = useState(false);
  const [mcpPageOpen, setMcpPageOpen] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState(300);
  const [branchName, setBranchName] = useState('main');
  const [approvalMode, setApprovalMode] = useState<'ask' | 'auto' | 'readonly'>('ask');
  const [agentReady, setAgentReady] = useState(false);
  // Track empty/newly-created sessions per project so repeated "New chat" clicks
  // don't spawn unlimited empty chats. One empty session per project is enough.
  const emptySessionIdsRef = useRef<Map<string, Set<string>>>(new Map());

  const allModelIds = useMemo(() => {
    const ids: string[] = [];
    ids.push(...categorizedModels.local);
    ids.push(...categorizedModels.openrouter.map((m) => m.id));
    ids.push(...categorizedModels.openai.map((m) => m.id));
    ids.push(...categorizedModels.claude.map((m) => m.id));
    return ids;
  }, [categorizedModels]);

  const hasModels = allModelIds.length > 0;

  // If the persisted model selection is not actually available (no API key,
  // model uninstalled, etc.), fall back to the first available model so the
  // composer is never stuck with an invalid selection.
  useEffect(() => {
    if (hasModels && !allModelIds.includes(selectedModel)) {
      setSelectedModel(allModelIds[0]);
    }
  }, [hasModels, allModelIds, selectedModel]);


  const agentPanelRef = useRef<AgentChatPanelHandle>(null);

  const [projectSessions, setProjectSessions] = useState<Map<string, ChatSession[]>>(new Map());

  // Load persisted projects and their sessions
  const loadProjectsAndSessions = useCallback(async () => {
    try {
      const dbProjects = await listProjects();
      setProjects(dbProjects);
      if (dbProjects.length > 0) {
        const sessionsMap = new Map<string, ChatSession[]>();
        const results = await Promise.allSettled(
          dbProjects.map((p) => listAgentSessions(p.workspace_root))
        );
        results.forEach((result, i) => {
          if (result.status === 'fulfilled') {
            sessionsMap.set(dbProjects[i].workspace_root, result.value.map((s) => ({
              id: s.id,
              title: s.title,
              messages: [],
              modelName: s.model_name,
              createdAt: s.created_at,
              lastActiveAt: s.updated_at,
            })));
          }
        });
        setProjectSessions(sessionsMap);
      }
    } catch {
      setProjects([]);
    }
  }, []);

  useEffect(() => {
    if (workspaceRoot) {
      const projectName = workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Unknown Project';
      upsertProject(workspaceRoot, projectName).then(loadProjectsAndSessions).catch(loadProjectsAndSessions);
    } else {
      loadProjectsAndSessions();
    }
  }, [workspaceRoot, loadProjectsAndSessions]);

  // Load sessions when workspace changes
  useEffect(() => {
    if (!workspaceRoot) {
      setSessions([]);
      setActiveSessionId('');
      return;
    }
    // Guard against creating sessions with an empty/invalid model while models load.
    const modelToUse = allModelIds.includes(selectedModel) ? selectedModel : allModelIds[0] || '';
    let cancelled = false;
    (async () => {
      try {
        const dbSessions = await listAgentSessions(workspaceRoot);
        if (cancelled) return;
        if (dbSessions.length === 0) {
          const defaultDb = await createAgentSession('New Chat', modelToUse, workspaceRoot);
          if (cancelled) return;
          const defaultSession: ChatSession = {
            id: defaultDb.id,
            title: defaultDb.title,
            messages: [],
            modelName: defaultDb.model_name || modelToUse,
            createdAt: defaultDb.created_at,
            lastActiveAt: defaultDb.updated_at,
          };
          setSessions([defaultSession]);
          setActiveSessionId(defaultDb.id);
          emptySessionIdsRef.current.set(workspaceRoot, new Set([defaultDb.id]));
          if (defaultDb.model_name !== modelToUse) {
            setSelectedModel(modelToUse);
          }
          return;
        }
        const loaded: ChatSession[] = dbSessions.map((s) => ({
          id: s.id,
          title: s.title,
          messages: [],
          modelName: s.model_name,
          createdAt: s.created_at,
          lastActiveAt: s.updated_at,
        }));
        setSessions(loaded);
        setActiveSessionId(loaded[0].id);
      } catch {
        const fallback: ChatSession = {
          id: `session-${Date.now()}`,
          title: 'New Chat',
          messages: [],
          modelName: modelToUse,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        setSessions([fallback]);
        setActiveSessionId(fallback.id);
      }
    })();
    return () => { cancelled = true; };
  }, [workspaceRoot, selectedModel]);

  // Keep the cross-project session cache in sync with the current project's
  // session list. This is what makes existing projects and their chats show
  // up reliably in the left sidebar when the user switches projects.
  useEffect(() => {
    if (!workspaceRoot) return;
    setProjectSessions((prev) => {
      const existing = prev.get(workspaceRoot);
      if (existing && existing.length === sessions.length && existing.every((s, i) => s.id === sessions[i]?.id)) {
        return prev;
      }
      const next = new Map(prev);
      next.set(workspaceRoot, sessions);
      return next;
    });
  }, [workspaceRoot, sessions]);

  const handleOpenProject = useCallback(async () => {
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        setWorkspaceRoot(selected);
        setActiveMainTab('agent');
        const projectName = selected.replace(/\\/g, '/').split('/').filter(Boolean).pop() || selected;
        await upsertProject(selected, projectName);
        const updatedProjects = await listProjects();
        setProjects(updatedProjects);
      }
    } catch (err) {
      console.error('[AgentTab] Failed to open directory:', err);
    }
  }, [setWorkspaceRoot]);

  const handleNewProject = useCallback(async () => {
    await handleOpenProject();
  }, [handleOpenProject]);

  const handleToggleRightPanel = useCallback(() => {
    setRightPanelOpen((prev) => !prev);
  }, []);

  const handleToggleTerminal = useCallback(() => {
    setShowTerminal((prev) => !prev);
  }, []);

  const handleInspectorResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = inspectorWidth;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = startX - moveEvent.clientX; // Leftward movement increases width
      const newWidth = Math.max(200, Math.min(startWidth + deltaX, 800));
      setInspectorWidth(newWidth);
    };

    const onPointerUp = () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
  }, [inspectorWidth]);

  // Route agent tool activity to the right inspector view (UX plan §3) and
  // accumulate read/search targets into the Sources panel (§4A).
  // - run_command → open Command Output view so raw CLI logs stream on the
  //   right instead of cluttering the chat.
  // - write_file / edit_file → open Review/Diff view for accept/reject.
  // - read_file / search_code → track the path under Sources.
  const handleToolEvent = useCallback((event: AgentToolEvent) => {
    if (event.type === 'command') {
      setInspectorView({ type: 'command', command: event.command, output: event.output });
    } else if (event.type === 'edit') {
      setInspectorView({ type: 'review' });
    } else if (event.type === 'contextFile') {
      setContextFiles((prev) => prev.includes(event.path) ? prev : [...prev, event.path]);
    }
  }, []);

  // Allow the Sources panel to drop a file from the agent's tracked context.
  const handleRemoveContextFile = useCallback((path: string) => {
    setContextFiles((prev) => prev.filter((p) => p !== path));
  }, []);

  const handleNewSession = useCallback(async () => {
    if (!workspaceRoot) {
      addToast('Open a project first', 'error');
      return;
    }

    // Reuse the existing empty session for this project instead of creating another.
    const existingEmpty = Array.from(emptySessionIdsRef.current.get(workspaceRoot) ?? [])
      .find((id) => sessions.some((s) => s.id === id));
    if (existingEmpty) {
      setActiveSessionId(existingEmpty);
      return;
    }

    try {
      const dbSession = await createAgentSession('New Chat', selectedModel, workspaceRoot);
      const newSession: ChatSession = {
        id: dbSession.id,
        title: dbSession.title,
        messages: [],
        modelName: dbSession.model_name,
        createdAt: dbSession.created_at,
        lastActiveAt: dbSession.updated_at,
      };
      setSessions((prev) => [newSession, ...prev]);
      setActiveSessionId(newSession.id);
      const projectSet = emptySessionIdsRef.current.get(workspaceRoot) ?? new Set<string>();
      projectSet.add(newSession.id);
      emptySessionIdsRef.current.set(workspaceRoot, projectSet);
      addToast('New chat created', 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      addToast(`New chat failed: ${message}`, 'error');
      const temp: ChatSession = {
        id: `temp-${Date.now()}`,
        title: 'New Chat',
        messages: [],
        modelName: selectedModel,
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
      };
      setSessions((prev) => [temp, ...prev]);
      setActiveSessionId(temp.id);
      const projectSet = emptySessionIdsRef.current.get(workspaceRoot) ?? new Set<string>();
      projectSet.add(temp.id);
      emptySessionIdsRef.current.set(workspaceRoot, projectSet);
    }
  }, [workspaceRoot, selectedModel, addToast, sessions]);

  const handleSelectSession = useCallback((id: string) => {
    setActiveSessionId(id);
  }, []);

  // Persist a session rename to the DB and update every local session list
  // (current view + cross-project cache) so the new title shows everywhere.
  const handleRenameSession = useCallback(async (sessionId: string, title: string) => {
    setSessions((prev) => prev.map((s) => s.id === sessionId ? { ...s, title } : s));
    setProjectSessions((prev) => {
      const next = new Map(prev);
      for (const [root, list] of next) {
        next.set(root, list.map((s) => s.id === sessionId ? { ...s, title } : s));
      }
      return next;
    });
    try {
      await renameAgentSession(sessionId, title);
    } catch (err) {
      addToast(`Rename failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [addToast]);

  // Delete a session from the DB and prune it from all local session lists.
  // If the deleted session was active, fall back to the first remaining session
  // (creating a fresh one if the project is now empty).
  const handleDeleteSession = useCallback(async (sessionId: string) => {
    const remaining = sessions.filter((s) => s.id !== sessionId);
    setSessions(remaining);
    setProjectSessions((prev) => {
      const next = new Map(prev);
      for (const [root, list] of next) {
        next.set(root, list.filter((s) => s.id !== sessionId));
      }
      return next;
    });
    // Remove from the empty-session tracker as well.
    emptySessionIdsRef.current.forEach((set) => set.delete(sessionId));
    try {
      await deleteAgentSession(sessionId);
    } catch (err) {
      addToast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    // If the active session was deleted, switch to another (or clear).
    if (activeSessionId === sessionId) {
      if (remaining.length > 0) {
        setActiveSessionId(remaining[0].id);
      } else {
        setActiveSessionId('');
      }
    }
  }, [sessions, activeSessionId, addToast]);

  const handleSelectProject = useCallback((root: string) => {
    setWorkspaceRoot(root);
    setActiveMainTab('agent');
  }, [setWorkspaceRoot, setActiveMainTab]);

  const handleNewSessionInProject = useCallback(async (root: string) => {
    setWorkspaceRoot(root);
    setActiveMainTab('agent');

    // If this project already has an unused empty session, just switch to it.
    const existingEmpty = Array.from(emptySessionIdsRef.current.get(root) ?? [])
      .find((id) => (projectSessions.get(root) ?? sessions).some((s) => s.id === id));
    if (existingEmpty) {
      return;
    }

    const projectName = root.replace(/\\/g, '/').split('/').filter(Boolean).pop() || root;
    await upsertProject(root, projectName);
    const updatedProjects = await listProjects();
    setProjects(updatedProjects);
    try {
      const dbSession = await createAgentSession('New Chat', selectedModel, root);
      const newSession: ChatSession = {
        id: dbSession.id,
        title: dbSession.title,
        messages: [],
        modelName: dbSession.model_name,
        createdAt: dbSession.created_at,
        lastActiveAt: dbSession.updated_at,
      };
      setActiveSessionId(newSession.id);
      const projectSet = emptySessionIdsRef.current.get(root) ?? new Set<string>();
      projectSet.add(newSession.id);
      emptySessionIdsRef.current.set(root, projectSet);
    } catch {
      // Session creation failure handled silently; workspace switch succeeds regardless
    }
  }, [setWorkspaceRoot, setActiveMainTab, selectedModel, projectSessions, sessions]);

  const handleContextProjectClick = useCallback(() => {
    handleOpenProject();
  }, [handleOpenProject]);

  const handleSend = useCallback((message: string) => {
    agentPanelRef.current?.sendMessage?.(message);
    if (workspaceRoot && activeSessionId) {
      emptySessionIdsRef.current.get(workspaceRoot)?.delete(activeSessionId);
    }
  }, [workspaceRoot, activeSessionId]);

  const handleStop = useCallback(() => {
    agentPanelRef.current?.stop?.();
  }, []);

  const handleAcceptEdit = useCallback(async (id: string) => {
    await agentPanelRef.current?.acceptEdit(id);
  }, []);

  const handleRejectEdit = useCallback(async (id: string) => {
    await agentPanelRef.current?.rejectEdit(id);
    if (selectedEditId === id) setSelectedEditId(null);
  }, [selectedEditId]);

  const handleEditsUpdate = useCallback((edits: PendingEdit[]) => {
    setPendingEdits(edits);
  }, []);

  const handleHasMessagesChange = useCallback((hasMessages: boolean) => {
    setHasActiveConversation(hasMessages);
    if (hasMessages && workspaceRoot && activeSessionId) {
      emptySessionIdsRef.current.get(workspaceRoot)?.delete(activeSessionId);
    }
  }, [workspaceRoot, activeSessionId]);

  const activePendingEdit = pendingEdits.find((e) => e.id === selectedEditId && e.status === 'pending');

  // Fetch the real git branch whenever the workspace changes.
  // A non-git workspace is normal: we silently fall back to 'main' and let
  // GitStatusCard surface the "Initialize Git repository" action.
  useEffect(() => {
    if (!workspaceRoot) {
      setBranchName('main');
      return;
    }
    let cancelled = false;
    runGitCommand(workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
      .then((branch) => {
        if (cancelled) return;
        setBranchName(branch.trim() || 'main');
      })
      .catch(() => {
        if (cancelled) return;
        setBranchName('main');
      });
    return () => { cancelled = true; };
  }, [workspaceRoot]);

  /* ────────────────────────────────────────────────────────
     No workspace — Show sidebar + empty state with project open
     ──────────────────────────────────────────────────────── */
  if (!workspaceRoot) {
    return (
      <div className="flex-1 flex bg-[#0e0e0d]">
        <SessionSidebar
          workspaceRoot={null}
          sessions={[]}
          activeSessionId={null}
          onSelectSession={() => {}}
          onNewSession={() => {
            addToast('Open a project first', 'error');
          }}
          onOpenProject={handleOpenProject}
          onNewProject={handleNewProject}
          onOpenPlugins={() => setMcpPageOpen(true)}
          projects={projects}
          onSelectProject={handleSelectProject}
          projectSessions={projectSessions}
          onNewSessionInProject={handleNewSessionInProject}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
        />
        <div className="flex-1 flex items-center justify-center relative overflow-hidden">
          {/* Subtle ambient glow — Hermes-inspired */}
          <div className="absolute inset-0 pointer-events-none">
            <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[400px] rounded-full bg-[rgba(193,95,60,0.03)] blur-[120px]" />
          </div>
          <div className="text-center relative z-10">
            <h2 className="text-[20px] font-semibold text-[#e8e4dc] mb-2 tracking-[-0.02em]">Open a project to start</h2>
            <p className="text-[13px] text-[#6c6a64] mb-6">Choose a folder and the agent will work inside it.</p>
            <button
              onClick={handleOpenProject}
              className="px-5 py-2.5 text-[13px] font-medium rounded-xl bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-all duration-200 shadow-[0_0_20px_rgba(193,95,60,0.2)]"
            >
              Open project
            </button>
          </div>
        </div>
      </div>
    );
  }

  const projectName = workspaceRoot
    ? workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workspaceRoot
    : 'this project';

  const chatPanel = (
    <AgentChatPanel
      ref={agentPanelRef}
      workspaceRoot={workspaceRoot}
      categorizedModels={categorizedModels}
      pendingEdits={pendingEdits}
      onAcceptEdit={handleAcceptEdit}
      onRejectEdit={handleRejectEdit}
      onEditsUpdate={handleEditsUpdate}
      onFileSelect={(path) => setInspectorView({ type: 'file', path })}
      onFileExplorerRefresh={() => {}}
      activeFilePath={null}
      activeSelection={null}
      minimal
      externalAgentMode={agentMode}
      onAgentModeChange={setAgentMode}
      onRunningChange={setIsRunning}
      activeSessionId={activeSessionId}
      onActiveSessionChange={handleSelectSession}
      onHasMessagesChange={handleHasMessagesChange}
      onToggleRightPanel={handleToggleRightPanel}
      approvalMode={approvalMode}
      onReady={setAgentReady}
      onToolEvent={handleToolEvent}
    />
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e0e0d]">
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <SessionSidebar
          workspaceRoot={workspaceRoot}
          sessions={sessions}
          activeSessionId={activeSessionId}
          onSelectSession={handleSelectSession}
          onNewSession={handleNewSession}
          onOpenProject={handleOpenProject}
          onNewProject={handleNewProject}
          onOpenPlugins={() => setMcpPageOpen(true)}
          projects={projects}
          onSelectProject={handleSelectProject}
          projectSessions={projectSessions}
          onNewSessionInProject={handleNewSessionInProject}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
        />
        <div className="flex-1 flex flex-col min-w-0">
          {mcpPageOpen ? (
            <div className="flex-1 min-w-0 overflow-hidden">
              <McpPage onClose={() => setMcpPageOpen(false)} initialTab="installed" />
            </div>
          ) : (
            <>
              {/*
                Chat region. The AgentChatPanel is mounted exactly once and
                never moves in the React tree: toggling `hasActiveConversation`
                only flips CSS `display`, so React never unmounts the panel.
                This preserves session state, the in-flight stream, the
                AbortController, and the ToolExecutor across the empty → active
                transition. The welcome hero renders as a sibling overlay shown
                only while there is no conversation yet.
              */}
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
                {/* ─── Top Header (Codex style) ─── */}
                <div className="flex-shrink-0 h-11 flex items-center justify-between px-4 border-b border-[rgba(250,249,245,0.04)] bg-[#111110]">
                  <div className="flex items-center gap-2">
                    {/* Model Selector dropdown (moved from Composer) */}
                    <div className="relative">
                      <select
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        className="appearance-none bg-[rgba(250,249,245,0.04)] border border-[rgba(250,249,245,0.06)] rounded-md px-2 py-1 text-[11px] text-[#a09d96] focus:outline-none hover:bg-[rgba(250,249,245,0.06)] hover:text-[#e8e4dc] transition-colors"
                      >
                        {categorizedModels.local.length > 0 && <optgroup label="Local">{categorizedModels.local.map(m => <option key={m} value={m}>{m}</option>)}</optgroup>}
                        {categorizedModels.openrouter.length > 0 && <optgroup label="OpenRouter">{categorizedModels.openrouter.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>}
                        {categorizedModels.openai.length > 0 && <optgroup label="OpenAI">{categorizedModels.openai.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>}
                        {categorizedModels.claude.length > 0 && <optgroup label="Claude">{categorizedModels.claude.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>}
                      </select>
                    </div>
                    {/* Approval Mode dropdown */}
                    <div className="relative">
                      <select
                        value={approvalMode}
                        onChange={(e) => setApprovalMode(e.target.value as 'ask' | 'auto' | 'readonly')}
                        className="appearance-none bg-[rgba(250,249,245,0.04)] border border-[rgba(250,249,245,0.06)] rounded-md px-2 py-1 text-[11px] text-[#a09d96] focus:outline-none hover:bg-[rgba(250,249,245,0.06)] hover:text-[#e8e4dc] transition-colors"
                      >
                        <option value="ask">🛡 Ask for approval</option>
                        <option value="auto">⚡ Auto-approve</option>
                        <option value="readonly">👁 Read-only</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={handleToggleTerminal}
                      className={`flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-md transition-all duration-150 focus:outline-none ${showTerminal ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.08)]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'}`}
                      title="Toggle Terminal"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M5 7l4 4-4 4M12 17h7" /></svg>
                    </button>
                    <button
                      onClick={handleToggleRightPanel}
                      className={`flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-md transition-all duration-150 focus:outline-none ${rightPanelOpen ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.08)]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'}`}
                      title="Toggle Inspector"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
                    </button>
                  </div>
                </div>

                <div
                  className="flex-1 min-h-0 flex flex-col"
                  style={{ display: hasActiveConversation ? 'flex' : 'none' }}
                >
                  <AgentWorkspace>{chatPanel}</AgentWorkspace>
                </div>

                {/* ─── Hermes-inspired welcome hero ─── */}
                {!hasActiveConversation && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-6 overflow-y-auto">
                    {/* Ambient glow */}
                    <div className="absolute inset-0 pointer-events-none overflow-hidden">
                      <div className="absolute top-[20%] left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[500px] rounded-full bg-[rgba(193,95,60,0.025)] blur-[150px]" />
                      <div className="absolute bottom-[10%] left-1/2 -translate-x-1/2 translate-y-1/2 w-[500px] h-[300px] rounded-full bg-[rgba(140,120,200,0.015)] blur-[120px]" />
                    </div>

                    <div className="w-full max-w-[680px] relative z-10 animate-fade-in-soft">
                      {/* Hero title — Hermes-style serif */}
                      <h1 className="font-display text-[clamp(48px,7vw,72px)] text-center text-[#e8e4dc] leading-[0.95] tracking-[-0.035em] mb-4 select-none"
                          style={{ fontWeight: 400 }}>
                        OPENLLM
                        <br />
                        <span className="text-[#C15F3C]">STUDIO</span>
                      </h1>

                      {/* Subtitle */}
                      <p className="text-center text-[14px] text-[#6c6a64] mb-10 max-w-[420px] mx-auto leading-relaxed">
                        Type a task, question, or snippet. The agent remembers the session, 
                        cites its sources, and stops to ask when unsure.
                      </p>

                      {/* Composer */}
                      <AgentComposer
                        agentMode={agentMode}
                        onModeChange={setAgentMode}
                        onSend={handleSend}
                        onStop={handleStop}
                        isRunning={isRunning}
                        disabled={!hasModels || !agentReady}
                        placeholder={
                          !hasModels
                            ? 'No models available — add an API key or install a local model'
                            : !agentReady
                            ? 'Loading agent…'
                            : '+ Start with a goal'
                        }
                        selectedModel={selectedModel}
                        categorizedModels={categorizedModels}
                        onModelChange={setSelectedModel}
                        projectName={projectName}
                        branchName={branchName}
                        workspaceRoot={workspaceRoot}
                        approvalMode={approvalMode}
                        onApprovalModeChange={setApprovalMode}
                        onProjectClick={handleContextProjectClick}
                        onBranchChange={setBranchName}
                        hasMessages={hasActiveConversation}
                        variant="inline"
                      />
                    </div>
                  </div>
                )}
              </div>

              {hasActiveConversation && (
                <AgentComposer
                  agentMode={agentMode}
                  onModeChange={setAgentMode}
                  onSend={handleSend}
                  onStop={handleStop}
                  isRunning={isRunning}
                  disabled={!hasModels || !agentReady}
                  placeholder={
                    !hasModels
                      ? 'No models available — add an API key or install a local model'
                      : !agentReady
                      ? 'Loading agent…'
                      : 'Ask for follow-up changes'
                  }
                  selectedModel={selectedModel}
                  categorizedModels={categorizedModels}
                  onModelChange={setSelectedModel}
                  projectName={projectName}
                  branchName={branchName}
                  workspaceRoot={workspaceRoot}
                  approvalMode={approvalMode}
                  onApprovalModeChange={setApprovalMode}
                  onProjectClick={handleContextProjectClick}
                  onBranchChange={setBranchName}
                  hasMessages={hasActiveConversation}
                />
              )}
            </>
          )}
          {showTerminal && (
            <div style={{ height: terminalHeight }} className="flex-shrink-0 border-t border-[rgba(250,249,245,0.04)]">
              <TerminalPanel workspaceRoot={workspaceRoot} visible={showTerminal} />
            </div>
          )}
        </div>
        {!mcpPageOpen && rightPanelOpen && (
          <div 
            className="flex-shrink-0 h-full min-h-0 overflow-hidden bg-[#111110] border-l border-[rgba(250,249,245,0.05)] relative flex"
            style={{ width: inspectorWidth }}
          >
            <div
              className="absolute left-0 top-0 bottom-0 w-1 cursor-ew-resize hover:bg-[rgba(193,95,60,0.5)] z-10 transition-colors"
              onPointerDown={handleInspectorResize}
            />
            <div className="flex-1 min-w-0">
              <AgentInspector
                view={inspectorView}
                workspaceRoot={workspaceRoot}
                pendingEdits={pendingEdits}
                branchName={branchName}
                onViewChange={setInspectorView}
                onClose={handleToggleRightPanel}
              />
            </div>
          </div>
        )}
      </div>
      {selectedEditId && activePendingEdit && (
        <div className="fixed inset-y-0 right-0 w-[420px] bg-[#111110] border-l border-[rgba(250,249,245,0.06)] shadow-[0_0_40px_rgba(0,0,0,0.5)] z-50 flex flex-col animate-rise-in">
          <div className="flex items-center justify-between px-4 h-11 border-b border-[rgba(250,249,245,0.05)]">
            <span className="text-[13px] font-medium text-[#e8e4dc]">Review changes</span>
            <button
              onClick={() => setSelectedEditId(null)}
              className="p-1.5 rounded-lg text-[#6c6a64] hover:text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.06)]"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-auto p-4 space-y-3">
            <div className="text-[12px] text-[#6c6a64] font-mono">{activePendingEdit.path}</div>
            <DiffViewer oldText={activePendingEdit.original} newText={activePendingEdit.proposed} />
            <div className="flex gap-2">
              <button
                onClick={() => handleAcceptEdit(activePendingEdit.id)}
                className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[#7AC090]/15 text-[#7AC090] hover:bg-[#7AC090]/25 border border-[#7AC090]/20 transition-all duration-150"
              >
                Accept
              </button>
              <button
                onClick={() => handleRejectEdit(activePendingEdit.id)}
                className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[#C15F3C]/15 text-[#C15F3C] hover:bg-[#C15F3C]/25 border border-[#C15F3C]/20 transition-all duration-150"
              >
                Reject
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
