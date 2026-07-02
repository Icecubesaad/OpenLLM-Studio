import React, { useState, useCallback, useEffect, useRef } from 'react';
import { AgentTopBar } from './AgentTopBar';
import { SessionSidebar, type AgentMode } from './SessionSidebar';
import { AgentWorkspace } from './AgentWorkspace';
import { AgentComposer } from './AgentComposer';
import { AgentChatPanel, type AgentChatPanelHandle } from '../CodingWindow/AgentChatPanel';
import { TerminalPanel } from '../CodingWindow/TerminalPanel';
import { PendingEditsList } from '../CodingWindow/PendingEditsList';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { useAppStore } from '../../store/appStore';
import { openFolderDialog } from '../../lib/coding/tauri';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { PendingEdit, ChatSession } from '../../lib/coding/types';
import { listAgentSessions, createAgentSession, renameAgentSession, deleteAgentSession } from '../../lib/coding/tauri';

interface AgentTabProps {
  workspaceRoot: string | null;
  categorizedModels: CategorizedModels;
}

export function AgentTab({ workspaceRoot, categorizedModels }: AgentTabProps) {
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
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
  const [showTerminal, setShowTerminal] = useState(false);
  const [terminalHeight, setTerminalHeight] = useState(220);
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const [selectedEditId, setSelectedEditId] = useState<string | null>(null);
  const [showMcp, setShowMcp] = useState(false);

  const agentPanelRef = useRef<AgentChatPanelHandle>(null);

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
  }, [workspaceRoot, selectedModel]);

  const handleSelectSession = useCallback((id: string) => {
    setActiveSessionId(id);
  }, []);

  const handleRenameSession = useCallback(async (id: string, title: string) => {
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, title } : s));
    try {
      await renameAgentSession(id, title);
    } catch { /* ignore */ }
  }, []);

  const handleDeleteSession = useCallback(async (id: string) => {
    try {
      await deleteAgentSession(id);
    } catch { /* ignore */ }
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        const next = filtered[0]?.id || '';
        setActiveSessionId(next);
      }
      return filtered;
    });
  }, [activeSessionId]);

  const handleSend = useCallback((message: string) => {
    // The AgentChatPanel owns the input/send loop. We'll forward by setting
    // its input and triggering send through an imperative handle later.
    // For now this is a placeholder; the real wiring happens after refactoring.
    agentPanelRef.current?.sendMessage?.(message);
  }, []);

  const activeSession = sessions.find((s) => s.id === activeSessionId);

  const handleAcceptEdit = useCallback(async (id: string) => {
    await agentPanelRef.current?.acceptEdit(id);
  }, []);

  const handleRejectEdit = useCallback(async (id: string) => {
    await agentPanelRef.current?.rejectEdit(id);
    if (selectedEditId === id) setSelectedEditId(null);
  }, [selectedEditId]);

  const handleSelectEdit = useCallback((edit: PendingEdit) => {
    setSelectedEditId(edit.id);
  }, []);

  const handleEditsUpdate = useCallback((edits: PendingEdit[]) => {
    setPendingEdits(edits);
  }, []);

  const activePendingEdit = pendingEdits.find((e) => e.id === selectedEditId && e.status === 'pending');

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

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#141413]">
      <AgentTopBar
        workspaceRoot={workspaceRoot}
        threadTitle={activeSession?.title}
        onToggleTerminal={() => setShowTerminal((p) => !p)}
        onToggleMcp={() => setShowMcp((p) => !p)}
      />
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <SessionSidebar
          workspaceRoot={workspaceRoot}
          sessions={sessions}
          activeSessionId={activeSessionId}
          agentMode={agentMode}
          selectedModel={selectedModel}
          onSelectSession={handleSelectSession}
          onNewSession={handleNewSession}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
          onModeChange={setAgentMode}
          onModelChange={setSelectedModel}
          onOpenProject={handleOpenProject}
          onNewProject={handleNewProject}
        />
        <div className="flex-1 flex flex-col min-w-0">
          <AgentWorkspace>
            <AgentChatPanel
              ref={agentPanelRef}
              workspaceRoot={workspaceRoot}
              categorizedModels={categorizedModels}
              pendingEdits={pendingEdits}
              onAcceptEdit={handleAcceptEdit}
              onRejectEdit={handleRejectEdit}
              onEditsUpdate={handleEditsUpdate}
              onFileSelect={(path) => {
                // Switch to editor tab and open file
                setActiveMainTab('editor');
                // The editor tab needs to know which file to open; we can store this intent in localStorage
                localStorage.setItem('openllm-agent-selected-file', path);
              }}
              onFileExplorerRefresh={() => {}}
              activeFilePath={null}
              activeSelection={null}
              minimal
            />
          </AgentWorkspace>
          <AgentComposer
            agentMode={agentMode}
            onModeChange={setAgentMode}
            onSend={handleSend}
            placeholder="What should the agent do?"
          />
          {showTerminal && (
            <div style={{ height: terminalHeight }} className="flex-shrink-0 border-t border-[rgba(250,249,245,0.06)]">
              <TerminalPanel workspaceRoot={workspaceRoot} visible={showTerminal} />
            </div>
          )}
        </div>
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
          <div className="flex-1 overflow-auto p-4">
            <DiffViewer
              edit={activePendingEdit}
              onAccept={handleAcceptEdit}
              onReject={handleRejectEdit}
            />
          </div>
        </div>
      )}
    </div>
  );
}
