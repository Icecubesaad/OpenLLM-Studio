import { useState, useCallback, useEffect, useRef } from 'react';
import { FileExplorer, FileExplorerHandle } from './FileExplorer';
import { CodeEditor } from './CodeEditor';
import { AgentChatPanel } from './AgentChatPanel';
import { TerminalPanel } from './TerminalPanel';
import { readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';
import { addRecentProject } from '../../lib/coding/workspace';
import type { PendingEdit } from '../../lib/coding/types';

interface CodingWindowProps {
  availableModels: string[];
}

export function CodingWindow({ availableModels }: CodingWindowProps) {
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  const [fileContent, setFileContent] = useState<string>('');
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  // streamingWritePath tracks which file is being live-written so we can
  // clear the preview once the tool call finishes.
  const [streamingWritePath, setStreamingWritePath] = useState<string | null>(null);
  const [showAgentPanel, setShowAgentPanel] = useState(true);
  const [showTerminal, setShowTerminal] = useState(false);
  const [unsavedChanges, setUnsavedChanges] = useState<Record<string, string>>({});
  const [explorerWidth, setExplorerWidth] = useState(240);
  const [agentWidth, setAgentWidth] = useState(320);
  const [terminalHeight, setTerminalHeight] = useState(220);
  const [isDraggingExplorer, setIsDraggingExplorer] = useState(false);
  const [isDraggingAgent, setIsDraggingAgent] = useState(false);
  const [isDraggingTerminal, setIsDraggingTerminal] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorAreaRef = useRef<HTMLDivElement>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);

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
        setOpenFiles((prev) => prev.includes(path) ? prev : [...prev, path]);
      } catch (err) {
        console.error('Failed to read file:', err);
      }
    },
    [workspaceRoot, unsavedChanges]
  );

  const handleFolderOpen = useCallback((path: string) => {
    addRecentProject(path);
    setWorkspaceRoot(path);
    setActiveFile(null);
    setOpenFiles([]);
    setFileContent('');
    setPendingEdits([]);
    setUnsavedChanges({});
    setStreamingWritePath(null);
  }, []);

  const handleStreamingWrite = useCallback((path: string, chunk: string) => {
    if (!workspaceRoot) return;
    // Open the file tab immediately on first chunk so the user sees it appear
    setStreamingWritePath(path);
    setActiveFile(path);
    setOpenFiles((prev) => prev.includes(path) ? prev : [...prev, path]);
    setFileContent(chunk);
  }, [workspaceRoot]);

  // When streaming write finishes (tool executes), clear streaming state.
  const handleStreamingWriteDone = useCallback(() => {
    setStreamingWritePath(null);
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

  // Keyboard shortcuts: Ctrl+S, Ctrl+`, Alt+Z word wrap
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
      if (e.altKey && e.key === 'z') {
        e.preventDefault();
        setWordWrap((prev) => !prev);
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

  const MIN_EDITOR_WIDTH = 200;
  const MIN_TERMINAL_HEIGHT = 80;

  useEffect(() => {
    if (!isDraggingExplorer && !isDraggingAgent && !isDraggingTerminal) return;
    const handleMove = (e: MouseEvent) => {
      if (isDraggingExplorer && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const agentW = showAgentPanel ? agentWidth + 3 : 0; // 3px for resize handle
        const maxAllowed = rect.width - agentW - MIN_EDITOR_WIDTH - 3; // 3px for explorer handle
        const newWidth = Math.max(120, Math.min(maxAllowed, e.clientX - rect.left));
        setExplorerWidth(newWidth);
      }
      if (isDraggingAgent && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const explorerW = explorerWidth + 3; // 3px for resize handle
        const maxAllowed = rect.width - explorerW - MIN_EDITOR_WIDTH - 3; // 3px for agent handle
        const newWidth = Math.max(200, Math.min(maxAllowed, rect.right - e.clientX));
        setAgentWidth(newWidth);
      }
      if (isDraggingTerminal && editorAreaRef.current) {
        const rect = editorAreaRef.current.getBoundingClientRect();
        // Tab bar + breadcrumbs ≈ 60px, editor needs at least some space
        const topOffset = 60;
        const maxAllowed = rect.height - topOffset - MIN_TERMINAL_HEIGHT;
        const newHeight = Math.max(MIN_TERMINAL_HEIGHT, Math.min(maxAllowed, rect.bottom - e.clientY));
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
  }, [isDraggingExplorer, isDraggingAgent, isDraggingTerminal, explorerWidth, agentWidth, showAgentPanel]);

  const handleCloseTab = useCallback((path: string) => {
    setOpenFiles((prev) => {
      const next = prev.filter((p) => p !== path);
      if (path === activeFile) {
        const idx = prev.indexOf(path);
        const newActive = next[Math.min(idx, next.length - 1)] || null;
        setActiveFile(newActive);
        if (newActive && workspaceRoot) {
          if (unsavedChanges[newActive] !== undefined) {
            setFileContent(unsavedChanges[newActive]);
          } else {
            readWorkspaceFile(newActive, workspaceRoot).then(setFileContent).catch(() => setFileContent(''));
          }
        } else {
          setFileContent('');
        }
      }
      return next;
    });
  }, [activeFile, workspaceRoot, unsavedChanges]);

  const hasUnsaved = activeFile ? unsavedChanges[activeFile] !== undefined : false;

  // Add user-select: none during drag to prevent text selection
  useEffect(() => {
    if (isDraggingExplorer || isDraggingAgent || isDraggingTerminal) {
      document.body.style.userSelect = 'none';
      document.body.style.cursor = isDraggingTerminal ? 'row-resize' : 'col-resize';
    } else {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    }
  }, [isDraggingExplorer, isDraggingAgent, isDraggingTerminal]);

  return (
    <div className="flex h-full bg-[#070707] text-[#D4D4D4]" ref={containerRef}>
      {/* File Explorer */}
      <div style={{ width: explorerWidth }} className="flex-shrink-0">
        <FileExplorer
          ref={fileExplorerRef}
          workspaceRoot={workspaceRoot}
          activeFile={activeFile}
          onFileSelect={handleFileSelect}
          onFolderOpen={handleFolderOpen}
        />
      </div>

      {/* Explorer resize handle */}
      <div
        className="w-[4px] flex-shrink-0 bg-[#181818] hover:bg-[#C15F3C] cursor-col-resize transition-colors relative group"
        onMouseDown={handleExplorerDragStart}
      >
        <div className="absolute inset-y-0 -left-2 -right-2" />
      </div>

      {/* Main editor area */}
      <div className="flex-1 flex flex-col min-w-0" ref={editorAreaRef}>
        {/* Tab bar */}
        {openFiles.length > 0 && (
          <div className="flex items-center h-10 bg-[#0F0F0F] border-b border-[#242424] overflow-x-auto">
            {/* File tabs */}
            <div className="flex items-center flex-shrink-0">
              {openFiles.map((filePath) => {
                const tabName = filePath.split(/[\\/]/).pop() || filePath;
                const isActive = filePath === activeFile;
                const isUnsaved = unsavedChanges[filePath] !== undefined;
                return (
                  <div
                    key={filePath}
                    className={`flex items-center gap-1.5 px-3 py-1 border-r border-[#2A2A2A] text-[12px] font-code cursor-pointer group transition-colors ${
                      isActive ? 'bg-[#070707] text-[#F2F2F2]' : 'bg-[#0F0F0F] text-[#888] hover:text-[#D4D4D4] hover:bg-[#181818]'
                    }`}
                    onClick={() => handleFileSelect(filePath)}
                  >
                    <span className="truncate max-w-[140px]">{tabName}</span>
                    {isUnsaved && <span className="text-[#C15F3C] text-[8px]">●</span>}
                    <button
                      onClick={(e) => { e.stopPropagation(); handleCloseTab(filePath); }}
                      className="opacity-0 group-hover:opacity-100 text-[#666] hover:text-white transition-all ml-0.5"
                    >
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                );
              })}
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

        {/* Breadcrumbs — show path relative to workspace root, with the project folder as the first crumb */}
        {activeFile && (() => {
          // Normalize separators and strip workspace root prefix when present so
          // breadcrumbs read like "campus-events / src / main.js" instead of
          // dumping the entire C:\Users\... prefix.
          const normalize = (p: string) => p.replace(/\\/g, '/');
          const fileNorm = normalize(activeFile);
          const rootNorm = workspaceRoot ? normalize(workspaceRoot).replace(/\/+$/, '') : '';
          const projectName = rootNorm ? (rootNorm.split('/').pop() || rootNorm) : '';
          let relSegments: string[];
          if (rootNorm && fileNorm.toLowerCase().startsWith(rootNorm.toLowerCase() + '/')) {
            const rel = fileNorm.slice(rootNorm.length + 1);
            relSegments = [projectName, ...rel.split('/').filter(Boolean)];
          } else {
            // File is outside workspace (or no workspace) — fall back to absolute,
            // but drop empty leading segment from a leading slash.
            relSegments = fileNorm.split('/').filter(Boolean);
          }
          return (
            <div className="flex items-center h-7 px-3 bg-[#0B0B0B] border-b border-[#202020] text-[11px] font-code text-[#888] gap-1 overflow-x-auto">
              {relSegments.map((segment, i, arr) => (
                <span key={i} className="flex items-center gap-1 flex-shrink-0">
                  <span className={i === arr.length - 1 ? 'text-[#D4D4D4]' : 'hover:text-[#B1ADA1] cursor-pointer'}>
                    {segment}
                  </span>
                  {i < arr.length - 1 && (
                    <svg className="w-3 h-3 text-[#555] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  )}
                </span>
              ))}
              <div className="flex-1" />
              {wordWrap && (
                <span className="text-[10px] text-[#C15F3C] font-medium flex-shrink-0">Wrapping</span>
              )}
            </div>
          );
        })()}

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
                wordWrap={wordWrap}
                readOnly={streamingWritePath !== null}
              />
            </div>

            {/* Terminal resize handle */}
            {showTerminal && workspaceRoot && (
              <div
                className="h-[4px] flex-shrink-0 bg-[#181818] hover:bg-[#C15F3C] cursor-row-resize transition-colors relative group"
                onMouseDown={handleTerminalDragStart}
              >
                <div className="absolute inset-x-0 -top-2 -bottom-2" />
              </div>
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
              className="w-[4px] flex-shrink-0 bg-[#181818] hover:bg-[#C15F3C] cursor-col-resize transition-colors relative group"
              onMouseDown={handleAgentDragStart}
            >
              <div className="absolute inset-y-0 -left-2 -right-2" />
            </div>
          )}

          {/* Agent Chat Panel */}
          {showAgentPanel && workspaceRoot && (
            <div style={{ width: agentWidth }} className="flex-shrink-0 border-l border-[#242424] relative shadow-[-18px_0_40px_rgba(0,0,0,0.22)]">
              <AgentChatPanel
                workspaceRoot={workspaceRoot}
                availableModels={availableModels}
                pendingEdits={pendingEdits}
                onAcceptEdit={handleAcceptEdit}
                onRejectEdit={handleRejectEdit}
                onEditsUpdate={handleEditsUpdate}
                onFileSelect={handleFileSelect}
                onFileExplorerRefresh={() => fileExplorerRef.current?.refresh()}
                onStreamingWrite={handleStreamingWrite}
                onStreamingWriteDone={handleStreamingWriteDone}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
