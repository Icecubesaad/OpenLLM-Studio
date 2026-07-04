import { useState, useCallback, useEffect, useRef } from 'react';
import { SessionSidebar, type AgentMode } from './SessionSidebar';
import { AgentWorkspace } from './AgentWorkspace';
import { AgentComposer } from './AgentComposer';
import { AgentChatPanel, type AgentChatPanelHandle } from '../CodingWindow/AgentChatPanel';
import { AgentInspector } from './AgentInspector';
import type { InspectorView } from '../../lib/coding/types';
import { TerminalPanel } from '../CodingWindow/TerminalPanel';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { useAppStore } from '../../store/appStore';
import { openFolderDialog, runGitCommand } from '../../lib/coding/tauri';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { PendingEdit, ChatSession } from '../../lib/coding/types';
import { listAgentSessions, createAgentSession, listProjects, upsertProject } from '../../lib/coding/tauri';
import type { Project } from '../../lib/coding/tauri';
import { McpPage } from '../CodingWindow/McpPage';

interface AgentTabProps {
  workspaceRoot: string | null;
  categorizedModels: CategorizedModels;
}

export function AgentTab({ workspaceRoot, categorizedModels }: AgentTabProps) {
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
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
  const [showTerminal] = useState(false);
  const terminalHeight = 220;
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const [selectedEditId, setSelectedEditId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [inspectorView, setInspectorView] = useState<InspectorView>({ type: 'environment' });
  const [rightPanelOpen] = useState(true);
  const [hasActiveConversation, setHasActiveConversation] = useState(false);
  const [mcpPageOpen, setMcpPageOpen] = useState(false);
  const [branchName, setBranchName] = useState('main');
  const [usedSessionIds, setUsedSessionIds] = useState<Set<string>>(new Set());

  const agentPanelRef = useRef<AgentChatPanelHandle>(null);

  // Load persisted projects on mount
  useEffect(() => {
    listProjects().then(setProjects).catch(() => {});
  }, []);

  // Load sessions when workspace changes
  useEffect(() => {
    if (!workspaceRoot) {
      setSessions([]);
      setActiveSessionId('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const dbSessions = await listAgentSessions(workspaceRoot);
        if (cancelled) return;
        if (dbSessions.length === 0) {
          const defaultDb = await createAgentSession('New Chat', selectedModel, workspaceRoot);
          if (cancelled) return;
          setSessions([{
            id: defaultDb.id,
            title: defaultDb.title,
            messages: [],
            modelName: defaultDb.model_name,
            createdAt: defaultDb.created_at,
            lastActiveAt: defaultDb.updated_at,
          }]);
          setActiveSessionId(defaultDb.id);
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
          modelName: selectedModel,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        setSessions([fallback]);
        setActiveSessionId(fallback.id);
      }
    })();
    return () => { cancelled = true; };
  }, [workspaceRoot, selectedModel]);

  const handleOpenProject = useCallback(async () => {
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        setWorkspaceRoot(selected);
        const projectName = selected.replace(/\\/g, '/').split('/').filter(Boolean).pop() || selected;
        await upsertProject(selected, projectName);
        const updatedProjects = await listProjects();
        setProjects(updatedProjects);
      }
    } catch (err) {
      console.error('Failed to open directory:', err);
    }
  }, [setWorkspaceRoot]);

  const handleNewProject = useCallback(async () => {
    await handleOpenProject();
  }, [handleOpenProject]);

  const handleNewSession = useCallback(async () => {
    if (!workspaceRoot) return;

    // If the active session is still unused, don't create another one.
    if (activeSessionId && !usedSessionIds.has(activeSessionId)) {
      return;
    }

    // Reuse an existing empty "New Chat" session if one exists.
    const unusedSession = sessions.find(
      (s) => s.title === 'New Chat' && !usedSessionIds.has(s.id)
    );
    if (unusedSession) {
      setActiveSessionId(unusedSession.id);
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
    } catch {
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
    }
  }, [workspaceRoot, selectedModel, activeSessionId, usedSessionIds, sessions]);

  const handleSelectSession = useCallback((id: string) => {
    setActiveSessionId(id);
  }, []);

  const handleSelectProject = useCallback((root: string) => {
    setWorkspaceRoot(root);
  }, [setWorkspaceRoot]);

  const handleSend = useCallback((message: string) => {
    agentPanelRef.current?.sendMessage?.(message);
  }, []);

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
    if (hasMessages && activeSessionId) {
      setUsedSessionIds((prev) => new Set([...prev, activeSessionId]));
    }
  }, [activeSessionId]);

  const activePendingEdit = pendingEdits.find((e) => e.id === selectedEditId && e.status === 'pending');

  // Fetch the real git branch whenever the workspace changes.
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

  if (!workspaceRoot) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#141413]">
        <div className="text-center">
          <h2 className="text-[20px] font-semibold text-[#faf9f5] mb-3">Open a project to start</h2>
          <p className="text-[13px] text-[#a09d96] mb-6">Choose a folder and the agent will work inside it.</p>
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={handleOpenProject}
              className="px-4 py-2 text-[13px] font-medium rounded-lg bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-colors"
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
    />
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#141413]">
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <SessionSidebar
          workspaceRoot={workspaceRoot}
          sessions={sessions}
          activeSessionId={activeSessionId}
          onSelectSession={handleSelectSession}
          onNewSession={handleNewSession}
          onOpenProject={handleOpenProject}
          onNewProject={handleNewProject}
          projects={projects}
          onSelectProject={handleSelectProject}
        />
        <div className="flex-1 flex flex-col min-w-0">
          {mcpPageOpen ? (
            <div className="flex-1 min-w-0 overflow-hidden">
              <McpPage onClose={() => setMcpPageOpen(false)} initialTab="installed" />
            </div>
          ) : !hasActiveConversation ? (
            <div className="flex-1 flex flex-col items-center justify-center px-6 overflow-y-auto">
              <div className="w-full max-w-[760px]">
                <h1 className="text-[28px] font-semibold text-[#faf9f5] text-center mb-8">
                  What should we build in {projectName}?
                </h1>

                <div className="hidden">{chatPanel}</div>
                <AgentComposer
                  agentMode={agentMode}
                  onModeChange={setAgentMode}
                  onSend={handleSend}
                  onStop={handleStop}
                  isRunning={isRunning}
                  placeholder="Do anything"
                  selectedModel={selectedModel}
                  categorizedModels={categorizedModels}
                  onModelChange={setSelectedModel}
                  projectName={projectName}
                  branchName={branchName}
                  variant="inline"
                />
              </div>
            </div>
          ) : (
            <>
              <AgentWorkspace>{chatPanel}</AgentWorkspace>
              <AgentComposer
                agentMode={agentMode}
                onModeChange={setAgentMode}
                onSend={handleSend}
                onStop={handleStop}
                isRunning={isRunning}
                placeholder="Ask for follow-up changes"
                selectedModel={selectedModel}
                categorizedModels={categorizedModels}
                onModelChange={setSelectedModel}
                projectName={projectName}
                branchName={branchName}
              />
            </>
          )}
          {showTerminal && (
            <div style={{ height: terminalHeight }} className="flex-shrink-0 border-t border-[rgba(250,249,245,0.06)]">
              <TerminalPanel workspaceRoot={workspaceRoot} visible={showTerminal} />
            </div>
          )}
        </div>
        {!mcpPageOpen && rightPanelOpen && (
          <div className="w-[340px] flex-shrink-0 bg-[#141413]">
            <AgentInspector view={inspectorView} workspaceRoot={workspaceRoot} pendingEdits={pendingEdits} branchName={branchName} onViewChange={setInspectorView} />
          </div>
        )}
      </div>
      {selectedEditId && activePendingEdit && (
        <div className="fixed inset-y-0 right-0 w-[420px] bg-[#1a1a18] border-l border-[rgba(250,249,245,0.06)] shadow-2xl z-50 flex flex-col">
          <div className="flex items-center justify-between px-4 h-11 border-b border-[rgba(250,249,245,0.06)]">
            <span className="text-[13px] font-medium text-[#faf9f5]">Review changes</span>
            <button
              onClick={() => setSelectedEditId(null)}
              className="p-1.5 rounded-lg text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320]"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-auto p-4 space-y-3">
            <div className="text-[12px] text-[#a5a29a] font-mono">{activePendingEdit.path}</div>
            <DiffViewer oldText={activePendingEdit.original} newText={activePendingEdit.proposed} />
            <div className="flex gap-2">
              <button
                onClick={() => handleAcceptEdit(activePendingEdit.id)}
                className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-md bg-[#7AC090]/20 text-[#7AC090] hover:bg-[#7AC090]/30"
              >
                Accept
              </button>
              <button
                onClick={() => handleRejectEdit(activePendingEdit.id)}
                className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-md bg-[#C15F3C]/20 text-[#C15F3C] hover:bg-[#C15F3C]/30"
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
