import { useState, useCallback, useEffect, useRef, useLayoutEffect } from 'react';
import { FileExplorer, FileExplorerHandle } from './FileExplorer';
import { CodeEditor } from './CodeEditor';
import { DiffViewer } from './DiffViewer';
import { AgentChatPanel } from './AgentChatPanel';
import { InlineEditModal } from './InlineEditModal';
import { TerminalPanel } from './TerminalPanel';
import { SearchPanel } from './SearchPanel';
import { ConfigPanel } from './ConfigPanel';
import { McpPage } from './McpPage';
import { GitBridgePanel } from '../GitBridgePanel';
import { useAppStore } from '../../store/appStore';
import { readWorkspaceFile, writeWorkspaceFile, openFolderDialog } from '../../lib/coding/tauri';
import { addRecentProject, getRecentProjects } from '../../lib/coding/workspace';
import type { PendingEdit } from '../../lib/coding/types';
import type { CategorizedModels } from '../../hooks/useCloudModels';

function computeDefaultAgentWidth(): number {
  const available = Math.max(400, window.innerWidth - 68);
  return Math.min(600, Math.max(300, Math.floor(available * 0.40)));
}

interface CodingWindowProps {
  categorizedModels: CategorizedModels;
}

export function CodingWindow({ categorizedModels }: CodingWindowProps) {
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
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
  const [activeActivity, setActiveActivity] = useState('explorer');
  const [mcpPageOpen, setMcpPageOpen] = useState(false);
  const [explorerWidth, setExplorerWidth] = useState(220);
  const [agentWidth, setAgentWidth] = useState(computeDefaultAgentWidth());
  const [terminalHeight, setTerminalHeight] = useState(220);
  const [isDraggingExplorer, setIsDraggingExplorer] = useState(false);
  const [isDraggingAgent, setIsDraggingAgent] = useState(false);
  const [isDraggingTerminal, setIsDraggingTerminal] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  // A4: current editor selection — surfaced to the agent for auto-context.
  const [editorSelection, setEditorSelection] = useState<string>('');
  // A2: Cmd+K inline edit modal.
  const [inlineEditOpen, setInlineEditOpen] = useState(false);
  const [savedFile, setSavedFile] = useState<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorAreaRef = useRef<HTMLDivElement>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);
  const agentDragStartRef = useRef<{ x: number; width: number }>({ x: 0, width: computeDefaultAgentWidth() });
  const explorerDragStartRef = useRef<{ x: number; width: number }>({ x: 0, width: 220 });
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const latestRef = useRef({ explorerWidth, agentWidth, showAgentPanel, activeActivity, workspaceRoot, mcpPageOpen });
  latestRef.current = { explorerWidth, agentWidth, showAgentPanel, activeActivity, workspaceRoot, mcpPageOpen };
  const rafRef = useRef(0);
  const explorerPanelRef = useRef<HTMLDivElement>(null);
  const agentPanelRef = useRef<HTMLDivElement>(null);
  const recalcRef = useRef<() => void>(() => {});
  recalcRef.current = () => {
    const s = latestRef.current;
    const next = clampWidths(s.explorerWidth, s.agentWidth, s.workspaceRoot, s.activeActivity, s.showAgentPanel, s.mcpPageOpen);
    const sidePanelVisible = !!s.workspaceRoot && !s.mcpPageOpen && (s.activeActivity === 'explorer' || s.activeActivity === 'search' || s.activeActivity === 'config' || s.activeActivity === 'git');
    const agentVisible = !!s.workspaceRoot && s.showAgentPanel;
    if (sidePanelVisible && s.explorerWidth !== next.explorerWidth) setExplorerWidth(next.explorerWidth);
    if (agentVisible && s.agentWidth !== next.agentWidth) setAgentWidth(next.agentWidth);
  };

  const ACTIVITY_BAR_WIDTH = 44;
  const RESIZE_HANDLE_WIDTH = 12;
  const MIN_EXPLORER_WIDTH = 160;
  const MIN_AGENT_WIDTH = 240;
  const MIN_EDITOR_WIDTH = 200;

  const getContainerWidth = useCallback(() => {
    return containerRef.current?.offsetWidth || Math.max(400, window.innerWidth - 68);
  }, []);

  const clampPanelWidth = useCallback((value: number, minWidth: number, maxWidth: number) => {
    const safeMax = Math.max(0, maxWidth);
    const safeMin = Math.min(minWidth, safeMax);
    return Math.max(safeMin, Math.min(value, safeMax));
  }, []);

  const clampWidths = useCallback((rawExplorer: number, rawAgent: number, ws: string | null, activity: string, showAgent: boolean, mcpOpen: boolean) => {
    const W = getContainerWidth();
    // Explorer and Search are side panels. MCP now opens a full-page view.
    const sidePanelVisible = !!ws && !mcpOpen && (activity === 'explorer' || activity === 'search' || activity === 'config' || activity === 'git');
    const agentVisible = !!ws && showAgent;
    const activityW = ws ? ACTIVITY_BAR_WIDTH : 0;
    const handlesW = (sidePanelVisible ? RESIZE_HANDLE_WIDTH : 0) + (agentVisible ? RESIZE_HANDLE_WIDTH : 0);
    const budget = Math.max(0, W - activityW - handlesW - MIN_EDITOR_WIDTH);

    if (!sidePanelVisible && !agentVisible) return { explorerWidth: 0, agentWidth: 0 };
    if (sidePanelVisible && !agentVisible) {
      return { explorerWidth: clampPanelWidth(rawExplorer, MIN_EXPLORER_WIDTH, budget), agentWidth: 0 };
    }
    if (!sidePanelVisible && agentVisible) {
      return { explorerWidth: 0, agentWidth: clampPanelWidth(rawAgent, MIN_AGENT_WIDTH, budget) };
    }

    const minTotal = MIN_EXPLORER_WIDTH + MIN_AGENT_WIDTH;
    if (budget >= minTotal) {
      const ex = clampPanelWidth(rawExplorer, MIN_EXPLORER_WIDTH, budget - MIN_AGENT_WIDTH);
      const ag = clampPanelWidth(rawAgent, MIN_AGENT_WIDTH, budget - ex);
      return { explorerWidth: ex, agentWidth: ag };
    }
    const exShare = Math.max(0, Math.min(MIN_EXPLORER_WIDTH, budget * (MIN_EXPLORER_WIDTH / minTotal)));
    return { explorerWidth: exShare, agentWidth: Math.max(0, budget - exShare) };
  }, [getContainerWidth, clampPanelWidth]);

  // ─── Clamp widths on mount and container resize — RAF-throttled + stable ref prevents churn
  useLayoutEffect(() => {
    let resizeRaf = 0;
    const recalc = () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        recalcRef.current();
      });
    };
    // Initial synchronous call — no RAF needed since this is before first paint
    recalcRef.current();

    const el = containerRef.current;
    let observer: ResizeObserver | undefined;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => recalc());
      observer.observe(el);
    }

    window.addEventListener('resize', recalc);
    return () => {
      cancelAnimationFrame(resizeRaf);
      window.removeEventListener('resize', recalc);
      observer?.disconnect();
    };
  }, []);

  const safePanelWidths = clampWidths(explorerWidth, agentWidth, workspaceRoot, activeActivity, showAgentPanel, mcpPageOpen);

  useEffect(() => {
    try {
      setRecentProjects(getRecentProjects());
    } catch (err) {
      console.error(err);
    }
  }, [workspaceRoot]);



  const normalizePath = (p: string) => p.replace(/\\/g, '/');

  const handleFileSelect = useCallback(
    async (rawPath: string) => {
      if (!workspaceRoot) return;
      const path = normalizePath(rawPath);
      try {
        if (unsavedChanges[path] !== undefined) {
          setFileContent(unsavedChanges[path]);
        } else {
          const content = await readWorkspaceFile(path, workspaceRoot);
          setFileContent(content);
        }
        setActiveFile(path);
        setOpenFiles((prev) => {
          const normPrev = prev.map(normalizePath);
          return normPrev.includes(path) ? prev : [...prev, path];
        });
      } catch {
        // File might not exist on disk yet (pending edit / newly created).
        // Check if we have the content in pending edits or unsaved changes.
        const pending = pendingEdits.find(
          (e) => normalizePath(e.path) === path && e.status === 'pending'
        );
        if (pending) {
          setFileContent(pending.proposed);
        } else if (unsavedChanges[path] !== undefined) {
          setFileContent(unsavedChanges[path]);
        } else {
          setFileContent(`// Unable to read ${path}`);
        }
        // Still open the tab so the user can see something
        setActiveFile(path);
        setOpenFiles((prev) => {
          const normPrev = prev.map(normalizePath);
          return normPrev.includes(path) ? prev : [...prev, path];
        });
      }
    },
    [workspaceRoot, unsavedChanges, pendingEdits]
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
    setAgentWidth(computeDefaultAgentWidth());
    setMcpPageOpen(false);
  }, []);

  const handleOpenProjectClick = useCallback(async () => {
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        handleFolderOpen(selected);
      }
    } catch (err) {
      console.error('Failed to open directory:', err);
    }
  }, [handleFolderOpen]);

  const handleStreamingWrite = useCallback((rawPath: string, chunk: string) => {
    if (!workspaceRoot) return;
    const path = normalizePath(rawPath);
    
    setStreamingWritePath(path);
    setUnsavedChanges((prev) => ({ ...prev, [path]: chunk }));

    setOpenFiles((prev) => {
      const normPrev = prev.map(normalizePath);
      if (!normPrev.includes(path)) {
        // First chunk for a new file: steal focus so user sees the new tab opening
        setActiveFile(path);
        setFileContent(chunk);
        return [...prev, path];
      }
      return prev;
    });

    setActiveFile((currentActive) => {
      // If the file is already open AND is currently active, update the editor view
      if (currentActive && normalizePath(currentActive) === path) {
        setFileContent(chunk);
      }
      return currentActive;
    });
  }, [workspaceRoot]);

  // When streaming write finishes (tool executes), clear streaming state.
  const handleStreamingWriteDone = useCallback(() => {
    setStreamingWritePath(null);
  }, []);

  const handleContentChange = useCallback(
    (value: string) => {
      setFileContent(value);
      if (activeFile) {
        setUnsavedChanges((prev) => ({ ...prev, [normalizePath(activeFile)]: value }));
      }
    },
    [activeFile]
  );

  const handleAcceptEdit = useCallback((id: string) => {
    setPendingEdits((prev) =>
      prev.map((e) => (e.id === id ? { ...e, status: 'accepted' as const } : e))
    );
    if (activeFile) {
      setUnsavedChanges((prev) => {
        const next = { ...prev };
        delete next[activeFile];
        return next;
      });
    }
  }, [activeFile]);

  const handleFileModified = useCallback(
    async (path: string) => {
      if (!workspaceRoot || !path) return;
      // Refresh explorer so new/deleted files appear
      fileExplorerRef.current?.refresh();
      // If the modified file is currently active and not unsaved, re-read it
      if (activeFile === path && unsavedChanges[path] === undefined) {
        try {
          const content = await readWorkspaceFile(path, workspaceRoot);
          setFileContent(content);
        } catch {
          // ignore
        }
      }
      // If it's open in another tab, clear any stale unsaved state
      if (unsavedChanges[path] !== undefined && activeFile !== path) {
        setUnsavedChanges((prev) => {
          const next = { ...prev };
          delete next[path];
          return next;
        });
      }
    },
    [activeFile, workspaceRoot, unsavedChanges]
  );

  const handleRejectEdit = useCallback((id: string) => {
    setPendingEdits((prev) =>
      prev.map((e) => (e.id === id ? { ...e, status: 'rejected' as const } : e))
    );
    if (activeFile) {
      setUnsavedChanges((prev) => {
        const next = { ...prev };
        delete next[activeFile];
        return next;
      });
    }
  }, [activeFile]);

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
      // Show save indicator on tab
      setSavedFile(activeFile);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSavedFile(null), 1500);
    } catch (err) {
      console.error('Failed to save file:', err);
    }
  }, [activeFile, workspaceRoot, unsavedChanges]);

  const handleSaveRef = useRef<() => Promise<void>>(async () => {});
  handleSaveRef.current = handleSave;

  // Keyboard shortcuts: Ctrl+S, Ctrl+`, Alt+Z word wrap, Ctrl+/ shortcuts help
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleSaveRef.current();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '`') {
        e.preventDefault();
        setShowTerminal((prev) => !prev);
      }
      if (e.altKey && e.key === 'z') {
        e.preventDefault();
        setWordWrap((prev) => !prev);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        setShowShortcuts((prev) => !prev);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f')) {
        e.preventDefault();
        if (workspaceRoot) setActiveActivity((prev) => prev === 'search' ? '' : 'search');
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
        e.preventDefault();
        if (workspaceRoot) setMcpPageOpen((prev) => !prev);
      }
      // A2: Ctrl+K opens the inline-edit modal when an editor is focused.
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        if (activeFile && workspaceRoot) {
          e.preventDefault();
          setInlineEditOpen(true);
        }
      }
      if (e.key === 'Escape') {
        if (mcpPageOpen) {
          e.preventDefault();
          setMcpPageOpen(false);
        } else if (showShortcuts) {
          e.preventDefault();
          setShowShortcuts(false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showShortcuts, activeFile, workspaceRoot, mcpPageOpen]);

  // Resize handlers
  const handleExplorerDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    explorerDragStartRef.current = { x: e.clientX, width: latestRef.current.explorerWidth };
    setIsDraggingExplorer(true);
  }, []);

  const handleAgentDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    agentDragStartRef.current = { x: e.clientX, width: latestRef.current.agentWidth };
    setIsDraggingAgent(true);
  }, []);

  const handleTerminalDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDraggingTerminal(true);
  }, []);

  const MIN_TERMINAL_HEIGHT = 80;

  useEffect(() => {
    if (!isDraggingExplorer && !isDraggingAgent && !isDraggingTerminal) return;
    const handleMove = (e: MouseEvent) => {
      const s = latestRef.current;
      const W = containerRef.current?.offsetWidth || Math.max(400, window.innerWidth - 68);
      if (isDraggingExplorer) {
        const clientX = e.clientX;
        cancelAnimationFrame(rafRef.current);
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = 0;
          const activityW = s.workspaceRoot ? ACTIVITY_BAR_WIDTH : 0;
          const agentHandleW = s.showAgentPanel && s.workspaceRoot ? RESIZE_HANDLE_WIDTH : 0;
          const rightSidebarW = s.showAgentPanel && s.workspaceRoot ? s.agentWidth + agentHandleW : 0;
          const maxW = W - activityW - rightSidebarW - RESIZE_HANDLE_WIDTH - MIN_EDITOR_WIDTH;
          const delta = clientX - explorerDragStartRef.current.x;
          const nextWidth = clampPanelWidth(explorerDragStartRef.current.width + delta, MIN_EXPLORER_WIDTH, maxW);
          if (explorerPanelRef.current) {
            explorerPanelRef.current.style.width = nextWidth + 'px';
            explorerPanelRef.current.style.maxWidth = nextWidth + 'px';
          }
        });
      }
      if (isDraggingAgent) {
        const clientX = e.clientX;
        cancelAnimationFrame(rafRef.current);
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = 0;
          const activityW = s.workspaceRoot ? ACTIVITY_BAR_WIDTH : 0;
          const explorerW = s.workspaceRoot && !s.mcpPageOpen && (s.activeActivity === 'explorer' || s.activeActivity === 'search' || s.activeActivity === 'config' || s.activeActivity === 'git') ? s.explorerWidth + RESIZE_HANDLE_WIDTH : 0;
          const maxW = W - activityW - explorerW - RESIZE_HANDLE_WIDTH - MIN_EDITOR_WIDTH;
          const delta = agentDragStartRef.current.x - clientX;
          const nextWidth = clampPanelWidth(agentDragStartRef.current.width + delta, MIN_AGENT_WIDTH, maxW);
          if (agentPanelRef.current) {
            agentPanelRef.current.style.width = nextWidth + 'px';
            agentPanelRef.current.style.maxWidth = nextWidth + 'px';
          }
        });
      }
      if (isDraggingTerminal && editorAreaRef.current) {
        const rect = editorAreaRef.current.getBoundingClientRect();
        const maxH = rect.height - 60 - MIN_TERMINAL_HEIGHT;
        const nextH = Math.max(MIN_TERMINAL_HEIGHT, Math.min(maxH, rect.bottom - e.clientY));
        cancelAnimationFrame(rafRef.current);
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = 0;
          setTerminalHeight(nextH);
        });
      }
    };
    const handleUp = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      // Sync drag widths back to React state
      if (isDraggingExplorer && explorerPanelRef.current) {
        const w = parseFloat(explorerPanelRef.current.style.width);
        if (!isNaN(w)) setExplorerWidth(w);
      }
      if (isDraggingAgent && agentPanelRef.current) {
        const w = parseFloat(agentPanelRef.current.style.width);
        if (!isNaN(w)) setAgentWidth(w);
      }
      setIsDraggingExplorer(false);
      setIsDraggingAgent(false);
      setIsDraggingTerminal(false);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isDraggingExplorer, isDraggingAgent, isDraggingTerminal, clampPanelWidth]);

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

  // If the active file has a pending edit, show the diff viewer in the main editor
  const activePendingEdit = pendingEdits.find((e) => {
    const normalize = (p: string) => p.replace(/\\/g, '/');
    return normalize(e.path) === normalize(activeFile || '') && e.status === 'pending';
  });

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
    <div className="flex h-full bg-[#141413] text-[#e8e4dc] overflow-hidden relative" ref={containerRef}>

      {/* Main Content Area */}
      {/* Activity Bar — compact, Zed-inspired */}
      {workspaceRoot && (
        <div className="w-[44px] flex-shrink-0 flex flex-col items-center gap-2 z-10 pt-3 shadow-[inset_-1px_0_0_rgba(250,249,245,0.04)] bg-[#1a1a18]">
          <button
            title="Explorer"
            className={`click-scale p-2 rounded-[10px] transition-all duration-200 ease-editorial flex items-center justify-center w-[36px] h-[36px] ${activeActivity === 'explorer' && !mcpPageOpen ? 'bg-[#252320] text-[#faf9f5] shadow-inner-soft' : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b]'}`}
            onClick={() => {
              setMcpPageOpen(false);
              setActiveActivity(prev => prev === 'explorer' ? '' : 'explorer');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          </button>
          <button
            title="Search (Ctrl+Shift+F)"
            className={`click-scale p-2 rounded-[10px] transition-all duration-200 ease-editorial flex items-center justify-center w-[36px] h-[36px] ${activeActivity === 'search' && !mcpPageOpen ? 'bg-[#252320] text-[#faf9f5] shadow-inner-soft' : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b]'}`}
            onClick={() => {
              setMcpPageOpen(false);
              setActiveActivity(prev => prev === 'search' ? '' : 'search');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.35-4.35" />
            </svg>
          </button>
          <button
            title="MCP Servers (Ctrl+Shift+M)"
            className={`click-scale p-2 rounded-[10px] transition-all duration-200 ease-editorial flex items-center justify-center w-[36px] h-[36px] ${mcpPageOpen ? 'bg-[#252320] text-[#faf9f5] shadow-inner-soft' : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b]'}`}
            onClick={() => setMcpPageOpen((prev) => !prev)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
          </button>
          {/* Spacer pushes back button to bottom */}
          <div className="flex-1" />
          {/* Config / settings panel */}
          <button
            title="Config"
            className={`click-scale p-2 rounded-[10px] transition-all duration-200 ease-editorial flex items-center justify-center w-[36px] h-[36px] ${activeActivity === 'config' ? 'bg-[#252320] text-[#faf9f5] shadow-inner-soft' : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b]'}`}
            onClick={() => {
              setMcpPageOpen(false);
              setActiveActivity(prev => prev === 'config' ? '' : 'config');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
              <circle cx="8" cy="6" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="16" cy="12" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="10" cy="18" r="1.5" fill="currentColor" stroke="none" />
            </svg>
          </button>
          {/* Git bridge panel */}
          <button
            title="Git"
            className={`click-scale p-2 rounded-[10px] transition-all duration-200 ease-editorial flex items-center justify-center w-[36px] h-[36px] ${activeActivity === 'git' ? 'bg-[#252320] text-[#faf9f5] shadow-inner-soft' : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b]'}`}
            onClick={() => {
              setMcpPageOpen(false);
              setActiveActivity(prev => prev === 'git' ? '' : 'git');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a4 4 0 0 1-4 4H6" />
            </svg>
          </button>
          {/* Back to projects button */}
          <button
            title="Close project"
            className="click-scale p-2 rounded-[10px] transition-all duration-200 ease-editorial flex items-center justify-center w-[36px] h-[36px] text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b] mb-3"
            onClick={() => {
              setWorkspaceRoot(null);
              setActiveFile(null);
              setOpenFiles([]);
              setFileContent('');
              setPendingEdits([]);
              setUnsavedChanges({});
              setStreamingWritePath(null);
              setShowTerminal(false);
              setActiveActivity('');
              setMcpPageOpen(false);
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 12H5" />
              <path d="M12 19l-7-7 7-7" />
            </svg>
          </button>
        </div>
      )}

        {/* Side Panel — Explorer / Search / Config / Git (mutually exclusive). MCP opens a full-page view. */}
        {workspaceRoot && !mcpPageOpen && (activeActivity === 'explorer' || activeActivity === 'search' || activeActivity === 'config' || activeActivity === 'git') && (
          <>
            <div ref={explorerPanelRef} style={{ width: safePanelWidths.explorerWidth, maxWidth: safePanelWidths.explorerWidth }} className="shrink min-w-0 bg-[#1a1a18] overflow-hidden flex flex-col relative shadow-[inset_-1px_0_0_rgba(250,249,245,0.05)]">
              {activeActivity === 'explorer' && (
                <FileExplorer
                  ref={fileExplorerRef}
                  workspaceRoot={workspaceRoot}
                  activeFile={activeFile}
                  onFileSelect={handleFileSelect}
                  onFolderOpen={handleFolderOpen}
                />
              )}
              {activeActivity === 'search' && (
                <SearchPanel
                  workspaceRoot={workspaceRoot}
                  onFileSelect={handleFileSelect}
                />
              )}
              {activeActivity === 'config' && (
                <ConfigPanel workspaceRoot={workspaceRoot} />
              )}
              {activeActivity === 'git' && (
                <GitBridgePanel workspaceRoot={workspaceRoot} />
              )}
            </div>

            {/* Side panel resize handle */}
            <div
              className="w-[12px] flex-shrink-0 bg-transparent cursor-col-resize transition-colors relative group"
              onMouseDown={handleExplorerDragStart}
            >
              <div className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-transparent group-hover:bg-[#C15F3C] transition-colors" />
            </div>
          </>
        )}

        {/* Main editor area — replaced by McpPage when MCP full-page is open */}
        <div className="flex-1 flex flex-col min-w-0 bg-[#1a1a18]" ref={editorAreaRef}>
          {mcpPageOpen ? (
            <McpPage onClose={() => setMcpPageOpen(false)} />
          ) : (
          <>
        {/* Editor + Terminal (vertical split) + Agent Panel (horizontal split) */}
        <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
          {/* Left: Editor + Terminal stacked vertically */}
          <div className="flex-1 flex flex-col min-w-[200px] overflow-hidden">
            {/* Tab bar — compact, Zed-inspired */}
            {openFiles.length > 0 && (
              <div className="flex items-center h-[34px] bg-[#1a1a18] overflow-x-auto">
              {/* File tabs */}
              <div className="flex items-center flex-shrink-0">
                {openFiles.map((filePath) => {
                  const baseName = filePath.split(/[\\/]/).pop() || filePath;
                  const isActive = filePath === activeFile;
                  const isUnsaved = unsavedChanges[filePath] !== undefined;
                  const hasPendingDiff = pendingEdits.some((edit) => {
                    const normalize = (p: string) => p.replace(/\\/g, '/');
                    return normalize(edit.path) === normalize(filePath) && edit.status === 'pending';
                  });
                  const tabName = hasPendingDiff ? `Diff ${baseName}` : baseName;
                  return (
                    <div
                      key={filePath}
                      className={`click-scale flex items-center gap-1.5 px-3 py-1 text-[11px] font-medium cursor-pointer transition-colors duration-100 relative border-r border-[rgba(250,249,245,0.04)] min-w-[90px] ${
                        isActive 
                          ? 'bg-[#222220] text-[#E0E0E0] shadow-[inset_0_-1px_0_#C15F3C]' 
                          : 'bg-[#1a1a18] text-[#777] hover:bg-[#222220] hover:text-[#D4D4D4]'
                      }`}
                      onClick={() => handleFileSelect(filePath)}
                    >
                      <span className="truncate max-w-[100px]">{tabName}</span>
                      {isUnsaved && <span className="text-[#C15F3C] text-[8px]">●</span>}
                      {savedFile === filePath && (
                        <svg className="w-3 h-3 text-[#7AC090] animate-fade-in-soft" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); handleCloseTab(filePath); }}
                        className="text-[#555] hover:text-white transition-colors ml-0.5 opacity-40 hover:opacity-100"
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

              {/* Terminal toggle */}
              {workspaceRoot && (
                <button
                  onClick={() => setShowTerminal(prev => !prev)}
                  className={`click-scale p-1.5 rounded-lg transition-all mr-1 ${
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
                className={`click-scale p-1.5 rounded-lg transition-all ${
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
              const normalize = (p: string) => p.replace(/\\/g, '/');
              const stripPrefix = (p: string) => p.replace(/^[/\\]+[?][/\\]+/, '');
              const fileNorm = stripPrefix(normalize(activeFile));
              const rootNorm = workspaceRoot ? stripPrefix(normalize(workspaceRoot)).replace(/\/+$/, '') : '';
              const projectName = rootNorm ? (rootNorm.split('/').pop() || rootNorm) : '';
              let relSegments: string[];
              if (rootNorm && fileNorm.toLowerCase().startsWith(rootNorm.toLowerCase() + '/')) {
                const rel = fileNorm.slice(rootNorm.length + 1);
                relSegments = [projectName, ...rel.split('/').filter(Boolean)];
              } else {
                relSegments = fileNorm.split('/').filter(Boolean);
              }
              return (
                <div className="flex items-center h-8 px-4 bg-[#0B0B0B] border-b border-[rgba(250,249,245,0.06)] text-[11px] text-[#777] gap-2 overflow-x-auto">
                  {relSegments.map((segment, i, arr) => (
                    <span key={i} className="flex items-center gap-1 flex-shrink-0">
                      <span className={`transition-colors duration-200 ${
                        i === arr.length - 1 ? 'text-[#D4D4D4]' : 'hover:text-[#B1ADA1] cursor-pointer'
                      }`}>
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
            {/* Code editor or Welcome Screen */}
            <div className="flex-1 min-h-0">
              {!workspaceRoot ? (
                <div className="flex items-center justify-center h-full bg-[#141413] relative overflow-hidden">
                  {/* Subtle warm radial glow behind the hero copy */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'radial-gradient(600px 400px at 50% 38%, rgba(193,95,60,0.08) 0%, transparent 65%), radial-gradient(900px 600px at 50% 100%, rgba(250,249,245,0.025) 0%, transparent 70%)',
                    }}
                  />
                  <div className="max-w-[520px] w-full px-6 flex flex-col items-center relative z-10 animate-fade-in-soft">
                    <img
                      src="/animation-logo.gif"
                      alt="OpenLLM Studio"
                      className="w-14 h-14 mb-6 rounded-xl object-contain"
                    />
                    <h1 className="font-display text-[44px] leading-[1.05] text-[#faf9f5] tracking-display-tight text-center mb-3">
                      Open a project to begin
                    </h1>
                    <p className="text-[14px] text-[#a09d96] text-center mb-10 max-w-[380px] leading-relaxed">
                      Choose a folder on your machine. Your code stays local —
                      the agent reads, edits, and runs it in place.
                    </p>

                    <button
                      onClick={handleOpenProjectClick}
                      className="click-scale group relative w-full py-3.5 px-5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-[10px] font-medium transition-all duration-200 ease-editorial mb-8 text-[14px] shadow-[0_8px_24px_-8px_rgba(193,95,60,0.55)] hover:shadow-[0_12px_32px_-8px_rgba(193,95,60,0.65)] focus:outline-none"
                    >
                      <span className="flex items-center justify-center gap-2">
                        <svg className="w-[16px] h-[16px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.69a1.5 1.5 0 0 1 1.06.44l1.81 1.81a1.5 1.5 0 0 0 1.06.44H19.5A1.5 1.5 0 0 1 21 10.19V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V7.5z" />
                        </svg>
                        Open a folder
                      </span>
                    </button>

                    {recentProjects.length > 0 && (
                      <div className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-[12px] overflow-hidden shadow-lift">
                        <div className="px-4 py-3 text-[10px] font-semibold text-[#a09d96] tracking-[0.15em] uppercase border-b border-[rgba(250,249,245,0.07)] flex items-center gap-2">
                          <span className="w-1 h-1 rounded-full bg-[#C15F3C]" />
                          Recent projects
                        </div>
                        <div className="flex flex-col">
                          {recentProjects.slice(0, 5).map((proj) => {
                            const name = proj.split(/[\\/]/).pop() || proj;
                            return (
                              <button
                                key={proj}
                                onClick={() => handleFolderOpen(proj)}
                                className="click-scale flex items-center justify-between px-4 py-3 hover:bg-[#252320] transition-colors duration-150 text-left group border-b border-[rgba(250,249,245,0.04)] last:border-0 focus:outline-none focus:bg-[#252320]"
                              >
                                <span className="flex items-center gap-2.5 min-w-0">
                                  <svg className="w-3.5 h-3.5 text-[#6c6a64] group-hover:text-[#C15F3C] transition-colors shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.69a1.5 1.5 0 0 1 1.06.44l1.81 1.81a1.5 1.5 0 0 0 1.06.44H19.5A1.5 1.5 0 0 1 21 10.19V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V7.5z" />
                                  </svg>
                                  <span className="text-[#faf9f5] font-medium text-[13px] truncate">{name}</span>
                                </span>
                                <span className="text-[#6c6a64] text-[11px] font-mono truncate max-w-[55%] group-hover:text-[#a09d96] transition-colors ml-3">{proj}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <p className="text-[11px] text-[#6c6a64] mt-8 font-mono">
                      <kbd className="px-1.5 py-0.5 rounded border border-[rgba(250,249,245,0.10)] bg-[#1f1e1b] text-[#a09d96]">Ctrl</kbd>
                      {' + '}
                      <kbd className="px-1.5 py-0.5 rounded border border-[rgba(250,249,245,0.10)] bg-[#1f1e1b] text-[#a09d96]">/</kbd>
                      {' for shortcuts'}
                    </p>
                  </div>
                </div>
              ) : activePendingEdit ? (
                <DiffViewer
                  edit={activePendingEdit}
                  onAccept={handleAcceptEdit}
                  onReject={handleRejectEdit}
                />
              ) : (
                <CodeEditor
                  content={fileContent}
                  path={activeFile || ''}
                  onChange={handleContentChange}
                  onSelectionChange={setEditorSelection}
                  wordWrap={wordWrap}
                  readOnly={streamingWritePath !== null}
                />
              )}
            </div>

            {/* Terminal resize handle */}
            {workspaceRoot && (
              <div
                className="h-[3px] flex-shrink-0 bg-[rgba(250,249,245,0.06)] hover:bg-[#C15F3C] cursor-row-resize transition-colors duration-200 relative group"
                onMouseDown={handleTerminalDragStart}
              >
                <div className="absolute inset-x-0 -top-2 -bottom-2" />
              </div>
            )}

            {/* Terminal panel — slide up/down with spring transition */}
            {workspaceRoot && (
              <div
                style={{ height: showTerminal ? terminalHeight : 0 }}
                className="flex-shrink-0 overflow-hidden"
              >
                <div className="h-full">
                  <TerminalPanel workspaceRoot={workspaceRoot} visible={showTerminal} />
                </div>
              </div>
            )}
          </div>

          {/* Agent resize handle */}
          {showAgentPanel && workspaceRoot && (
            <div
              className="w-[12px] flex-shrink-0 bg-transparent cursor-col-resize transition-colors relative group"
              onMouseDown={handleAgentDragStart}
            >
              <div className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-transparent group-hover:bg-[#C15F3C] transition-colors" />
            </div>
          )}

            {/* Agent Chat Panel — slide in/out with transition */}
            {showAgentPanel && workspaceRoot && (
              <div ref={agentPanelRef} style={{ width: safePanelWidths.agentWidth, maxWidth: safePanelWidths.agentWidth }} className="shrink min-w-0 bg-[#141413] border-l border-[rgba(250,249,245,0.06)] relative flex flex-col overflow-hidden">
                <AgentChatPanel
                  workspaceRoot={workspaceRoot}
                  categorizedModels={categorizedModels}
                  pendingEdits={pendingEdits}
                  onAcceptEdit={handleAcceptEdit}
                  onRejectEdit={handleRejectEdit}
                  onEditsUpdate={handleEditsUpdate}
                  onFileSelect={handleFileSelect}
                  onFileExplorerRefresh={() => fileExplorerRef.current?.refresh()}
                  onStreamingWrite={handleStreamingWrite}
                  onStreamingWriteDone={handleStreamingWriteDone}
                  onFileModified={handleFileModified}
                  activeFilePath={activeFile}
                  activeSelection={editorSelection}
                />
              </div>
            )}
          </div>
          </>
          )}
        </div>

      {/* A2: Inline Edit (Ctrl+K) */}
      {inlineEditOpen && activeFile && workspaceRoot && (
        <InlineEditModal
          workspaceRoot={workspaceRoot}
          filePath={activeFile}
          selection={editorSelection}
          selectedModel={categorizedModels.local[0] || categorizedModels.openrouter[0]?.id || ''}
          onClose={() => setInlineEditOpen(false)}
          onApplied={(p) => handleFileModified(p)}
        />
      )}

      {/* Keyboard Shortcuts Modal */}
      {showShortcuts && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowShortcuts(false)}>
          <div className="bg-[#1C1C1C] border border-[#2A2A2A] rounded-xl p-6 max-w-md w-full mx-4 shadow-2xl animate-rise-in" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-white">Keyboard Shortcuts</h2>
              <button
                onClick={() => setShowShortcuts(false)}
                className="click-scale text-[#666] hover:text-white transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between py-2 border-b border-[#2A2A2A]">
                <span className="text-[#B1ADA1] text-sm">Save file</span>
                <kbd className="px-2 py-1 bg-[#0A0A0A] border border-[#333] rounded text-xs font-mono text-[#D4D4D4]">
                  Ctrl+S
                </kbd>
              </div>
              <div className="flex items-center justify-between py-2 border-b border-[#2A2A2A]">
                <span className="text-[#B1ADA1] text-sm">Toggle terminal</span>
                <kbd className="px-2 py-1 bg-[#0A0A0A] border border-[#333] rounded text-xs font-mono text-[#D4D4D4]">
                  Ctrl+`
                </kbd>
              </div>
              <div className="flex items-center justify-between py-2 border-b border-[#2A2A2A]">
                <span className="text-[#B1ADA1] text-sm">Toggle word wrap</span>
                <kbd className="px-2 py-1 bg-[#0A0A0A] border border-[#333] rounded text-xs font-mono text-[#D4D4D4]">
                  Alt+Z
                </kbd>
              </div>
              <div className="flex items-center justify-between py-2 border-b border-[#2A2A2A]">
                <span className="text-[#B1ADA1] text-sm">Toggle MCP servers</span>
                <kbd className="px-2 py-1 bg-[#0A0A0A] border border-[#333] rounded text-xs font-mono text-[#D4D4D4]">
                  Ctrl+Shift+M
                </kbd>
              </div>
              <div className="flex items-center justify-between py-2">
                <span className="text-[#B1ADA1] text-sm">Show shortcuts</span>
                <kbd className="px-2 py-1 bg-[#0A0A0A] border border-[#333] rounded text-xs font-mono text-[#D4D4D4]">
                  Ctrl+/
                </kbd>
              </div>
            </div>
            <div className="mt-6 pt-4 border-t border-[#2A2A2A]">
              <p className="text-xs text-[#666] text-center">
                Press <kbd className="px-1.5 py-0.5 bg-[#0A0A0A] border border-[#333] rounded text-[10px] font-mono">Esc</kbd> or click outside to close
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
