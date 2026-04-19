import { useState, useCallback, useEffect, useRef } from 'react';
import { FileExplorer } from './FileExplorer';
import { CodeEditor } from './CodeEditor';
import { AgentChatPanel } from './AgentChatPanel';
import { TerminalPanel } from './TerminalPanel';
import { readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';
import type { PendingEdit } from '../../lib/coding/types';

interface CodingWindowProps {
  availableModels: string[];
}

export function CodingWindow({ availableModels }: CodingWindowProps) {
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const [showAgentPanel, setShowAgentPanel] = useState(true);
  const [showTerminal, setShowTerminal] = useState(false);
  const [unsavedChanges, setUnsavedChanges] = useState<Record<string, string>>({});
  const [explorerWidth, setExplorerWidth] = useState(240);
  const [agentWidth, setAgentWidth] = useState(320);
  const [terminalHeight, setTerminalHeight] = useState(220);
  const [isDraggingExplorer, setIsDraggingExplorer] = useState(false);
  const [isDraggingAgent, setIsDraggingAgent] = useState(false);
  const [isDraggingTerminal, setIsDraggingTerminal] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorAreaRef = useRef<HTMLDivElement>(null);

  const handleFileSelect = useCallback(
    async (path: string) => {
      if (!workspaceRoot) return;
      try {
        if (unsavedChanges[path] !== undefined) {
          setFileContent(unsavedChanges[path]);
        } else {
          const content = await readWorkspaceFile(path, workspaceRoot);
          setFileContent(content);
        }
        setActiveFile(path);
      } catch (err) {
        console.error('Failed to read file:', err);
      }
    },
    [workspaceRoot, unsavedChanges]
  );

  const handleFolderOpen = useCallback((path: string) => {
    setWorkspaceRoot(path);
    setActiveFile(null);
    setFileContent('');
    setPendingEdits([]);
    setUnsavedChanges({});
  }, []);

  const handleContentChange = useCallback(
    (value: string) => {
      setFileContent(value);
      if (activeFile) {
        setUnsavedChanges((prev) => ({ ...prev, [activeFile]: value }));
      }
    },
    [activeFile]
  );

  const handleAcceptEdit = useCallback(
    async (id: string) => {
      setPendingEdits((prev) =>
        prev.map((e) => (e.id === id ? { ...e, status: 'accepted' as const } : e))
      );
      if (activeFile && workspaceRoot) {
        try {
          const content = await readWorkspaceFile(activeFile, workspaceRoot);
          setFileContent(content);
          setUnsavedChanges((prev) => {
            const next = { ...prev };
            delete next[activeFile];
            return next;
          });
        } catch {
          // ignore
        }
      }
    },
    [activeFile, workspaceRoot]
  );

  const handleRejectEdit = useCallback((id: string) => {
    setPendingEdits((prev) =>
      prev.map((e) => (e.id === id ? { ...e, status: 'rejected' as const } : e))
    );
  }, []);

  const handleEditsUpdate = useCallback((edits: PendingEdit[]) => {
    setPendingEdits(edits);
  }, []);

  // Save file to disk
  const handleSave = useCallback(async () => {
    if (!activeFile || !workspaceRoot) return;
    const content = unsavedChanges[activeFile];
    if (content === undefined) return;
    try {
      await writeWorkspaceFile(activeFile, content, workspaceRoot);
      setUnsavedChanges((prev) => {
        const next = { ...prev };
        delete next[activeFile];
        return next;
      });
    } catch (err) {
      console.error('Failed to save file:', err);
    }
  }, [activeFile, workspaceRoot, unsavedChanges]);

  // Keyboard shortcuts: Ctrl+S, Ctrl+`
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleSave();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '`') {
        e.preventDefault();
        setShowTerminal((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave]);

  // Resize handlers
  const handleExplorerDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingExplorer(true);
  }, []);

  const handleAgentDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingAgent(true);
  }, []);

  const handleTerminalDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingTerminal(true);
  }, []);

  useEffect(() => {
    if (!isDraggingExplorer && !isDraggingAgent && !isDraggingTerminal) return;
    const handleMove = (e: MouseEvent) => {
      if (isDraggingExplorer && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const newWidth = Math.max(150, Math.min(400, e.clientX - rect.left));
        setExplorerWidth(newWidth);
      }
      if (isDraggingAgent && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const newWidth = Math.max(200, Math.min(600, rect.right - e.clientX));
        setAgentWidth(newWidth);
      }
      if (isDraggingTerminal && editorAreaRef.current) {
        const rect = editorAreaRef.current.getBoundingClientRect();
        const newHeight = Math.max(100, Math.min(500, rect.bottom - e.clientY));
        setTerminalHeight(newHeight);
      }
    };
    const handleUp = () => {
      setIsDraggingExplorer(false);
      setIsDraggingAgent(false);
      setIsDraggingTerminal(false);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isDraggingExplorer, isDraggingAgent, isDraggingTerminal]);

  const fileName = activeFile ? activeFile.split(/[\\/]/).pop() : null;
  const hasUnsaved = activeFile ? unsavedChanges[activeFile] !== undefined : false;

  return (
    <div className="flex h-full select-none" ref={containerRef}>
      {/* File Explorer */}
      <div style={{ width: explorerWidth }} className="flex-shrink-0">
        <FileExplorer
          workspaceRoot={workspaceRoot}
          activeFile={activeFile}
          onFileSelect={handleFileSelect}
          onFolderOpen={handleFolderOpen}
        />
      </div>

      {/* Explorer resize handle */}
      <div
        className="w-1 flex-shrink-0 bg-[#2A2A2A] hover:bg-[#C15F3C] cursor-col-resize transition-colors"
        onMouseDown={handleExplorerDragStart}
      />

      {/* Main editor area */}
      <div className="flex-1 flex flex-col min-w-0" ref={editorAreaRef}>
        {/* Tab bar */}
        {activeFile && (
          <div className="flex items-center h-9 bg-[#111111] border-b border-[#2A2A2A] px-2">
            <div className="flex items-center gap-1.5 px-3 py-1 bg-[#0A0A0A] border border-[#333333] rounded-t-lg text-xs">
              <span className="text-[#D4D4D4]">{fileName}</span>
              {hasUnsaved && <span className="text-[#C15F3C]">●</span>}
            </div>
            <div className="flex-1" />
            {hasUnsaved && (
              <button
                onClick={handleSave}
                className="px-2 py-1 mr-1 text-xs bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all"
                title="Save (Ctrl+S)"
              >
                Save
              </button>
            )}

            {/* Terminal toggle */}
            {workspaceRoot && (
              <button
                onClick={() => setShowTerminal(!showTerminal)}
                className={`p-1.5 rounded-lg transition-all mr-1 ${
                  showTerminal
                    ? 'text-[#C15F3C] bg-[#1C1C1C]'
                    : 'text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A]'
                }`}
                title={showTerminal ? 'Hide Terminal (Ctrl+`)' : 'Show Terminal (Ctrl+`)'}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </button>
            )}

            {/* Agent toggle */}
            <button
              onClick={() => setShowAgentPanel(!showAgentPanel)}
              className={`p-1.5 rounded-lg transition-all ${
                showAgentPanel
                  ? 'text-[#C15F3C] bg-[#1C1C1C]'
                  : 'text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A]'
              }`}
              title={showAgentPanel ? 'Hide Agent Panel' : 'Show Agent Panel'}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
                />
              </svg>
            </button>
          </div>
        )}

        {/* Editor + Terminal (vertical split) + Agent Panel (horizontal split) */}
        <div className="flex-1 flex min-h-0">
          {/* Left: Editor + Terminal stacked vertically */}
          <div className="flex-1 flex flex-col min-w-0">
            {/* Code editor */}
            <div className="flex-1 min-h-0">
              <CodeEditor
                content={fileContent}
                path={activeFile || ''}
                onChange={handleContentChange}
              />
            </div>

            {/* Terminal resize handle */}
            {showTerminal && workspaceRoot && (
              <div
                className="h-1 flex-shrink-0 bg-[#2A2A2A] hover:bg-[#C15F3C] cursor-row-resize transition-colors"
                onMouseDown={handleTerminalDragStart}
              />
            )}

            {/* Terminal panel */}
            {workspaceRoot && (
              <div
                style={{ height: showTerminal ? terminalHeight : 0 }}
                className={`flex-shrink-0 overflow-hidden transition-none ${showTerminal ? '' : 'h-0'}`}
              >
                <TerminalPanel workspaceRoot={workspaceRoot} visible={showTerminal} />
              </div>
            )}
          </div>

          {/* Agent resize handle */}
          {showAgentPanel && workspaceRoot && (
            <div
              className="w-1 flex-shrink-0 bg-[#2A2A2A] hover:bg-[#C15F3C] cursor-col-resize transition-colors"
              onMouseDown={handleAgentDragStart}
            />
          )}

          {/* Agent Chat Panel */}
          {showAgentPanel && workspaceRoot && (
            <div style={{ width: agentWidth }} className="flex-shrink-0 border-l border-[#2A2A2A] relative">
              <AgentChatPanel
                workspaceRoot={workspaceRoot}
                availableModels={availableModels}
                pendingEdits={pendingEdits}
                onAcceptEdit={handleAcceptEdit}
                onRejectEdit={handleRejectEdit}
                onEditsUpdate={handleEditsUpdate}
                onFileSelect={handleFileSelect}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
