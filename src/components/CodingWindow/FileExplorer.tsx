import { useState, useCallback, useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { listWorkspaceFiles, openFolderDialog, createWorkspaceDirectory, deleteWorkspacePath, renameWorkspacePath, writeWorkspaceFile } from '../../lib/coding/tauri';
import { getRecentProjects, addRecentProject, removeRecentProject } from '../../lib/coding/workspace';
import type { FileNode } from '../../lib/coding/types';
import { FileIcon, FolderIcon } from '../../lib/coding/fileIcons';

interface FileExplorerProps {
  workspaceRoot: string | null;
  activeFile: string | null;
  onFileSelect: (path: string) => void;
  onFolderOpen: (path: string) => void;
  onRefresh?: () => void;
}

export interface FileExplorerHandle {
  refresh: () => void;
}

export const FileExplorer = forwardRef<FileExplorerHandle, FileExplorerProps>(function FileExplorer({
  workspaceRoot,
  activeFile,
  onFileSelect,
  onFolderOpen,
}, ref) {
  const [tree, setTree] = useState<FileNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [, setRefreshKey] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; path: string; type: string } | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; type: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [creating, setCreating] = useState<{ parentPath: string; type: 'file' | 'directory' } | null>(null);
  const [createValue, setCreateValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{ path: string; type: string } | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);

  // Auto-load root when workspaceRoot changes
  useEffect(() => {
    if (workspaceRoot) {
      setExpandedDirs(new Set([workspaceRoot]));
      loadDirectory(workspaceRoot);
    } else {
      setTree([]);
    }
  }, [workspaceRoot]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus rename/create input when active
  useEffect(() => {
    if (renaming && renameInputRef.current) renameInputRef.current.focus();
  }, [renaming]);
  useEffect(() => {
    if (creating && createInputRef.current) createInputRef.current.focus();
  }, [creating]);

  // Close context menu on click outside
  useEffect(() => {
    const handler = () => setContextMenu(null);
    if (contextMenu) {
      window.addEventListener('click', handler);
      return () => window.removeEventListener('click', handler);
    }
  }, [contextMenu]);

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!workspaceRoot) return;
      setIsLoading(true);
      try {
        const nodes = await listWorkspaceFiles(dirPath, workspaceRoot);
        if (dirPath === workspaceRoot) {
          setTree(nodes);
        } else {
          setTree((prev) => insertChildren(prev, dirPath, nodes));
        }
      } catch (err) {
        console.error('Failed to load directory:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [workspaceRoot]
  );

  const handleOpenFolder = useCallback(async () => {
    try {
      const folder = await openFolderDialog();
      if (folder) {
        addRecentProject(folder);
        onFolderOpen(folder);
        setExpandedDirs(new Set([folder]));
      }
    } catch (err) {
      console.error('Failed to open folder:', err);
    }
  }, [onFolderOpen]);

  const toggleDir = useCallback(
    async (dirPath: string) => {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) {
          next.delete(dirPath);
        } else {
          next.add(dirPath);
          loadDirectory(dirPath);
        }
        return next;
      });
    },
    [loadDirectory]
  );

  const handleRefresh = useCallback(() => {
    if (workspaceRoot) {
      // Reload all currently expanded directories to pick up file system changes
      setExpandedDirs((prev) => {
        for (const dir of prev) {
          loadDirectory(dir);
        }
        return prev;
      });
    }
  }, [workspaceRoot, loadDirectory]);

  useImperativeHandle(ref, () => ({ refresh: handleRefresh }), [handleRefresh]);

  // ─── File management actions ───

  const handleCreateFile = useCallback((parentPath: string) => {
    setCreating({ parentPath, type: 'file' });
    setCreateValue('');
  }, []);

  const handleCreateFolder = useCallback((parentPath: string) => {
    setCreating({ parentPath, type: 'directory' });
    setCreateValue('');
  }, []);

  const handleCreateSubmit = useCallback(async () => {
    if (!creating || !createValue.trim() || !workspaceRoot) return;
    const { parentPath, type } = creating;
    const sep = parentPath.includes('\\') ? '\\' : '/';
    const fullPath = parentPath + sep + createValue.trim();

    try {
      if (type === 'directory') {
        await createWorkspaceDirectory(fullPath, workspaceRoot);
      } else {
        // Create empty file
        await writeWorkspaceFile(fullPath, '', workspaceRoot);
      }
      // Refresh the parent directory
      if (expandedDirs.has(parentPath)) {
        await loadDirectory(parentPath);
      } else {
        setExpandedDirs((prev) => new Set(prev).add(parentPath));
        await loadDirectory(parentPath);
      }
      if (type === 'file') onFileSelect(fullPath);
    } catch (err) {
      console.error('Failed to create:', err);
    }
    setCreating(null);
    setCreateValue('');
  }, [creating, createValue, workspaceRoot, expandedDirs, loadDirectory, onFileSelect]);

  const handleRenameStart = useCallback((path: string, type: string) => {
    const name = path.split(/[\\/]/).pop() || '';
    setRenaming({ path, type });
    setRenameValue(name);
  }, []);

  const handleRenameSubmit = useCallback(async () => {
    if (!renaming || !renameValue.trim() || !workspaceRoot) return;
    const { path: oldPath } = renaming;
    const parentDir = oldPath.split(/[\\/]/).slice(0, -1).join(oldPath.includes('\\') ? '\\' : '/');
    const sep = oldPath.includes('\\') ? '\\' : '/';
    const newPath = parentDir + sep + renameValue.trim();

    if (newPath === oldPath) {
      setRenaming(null);
      return;
    }

    try {
      await renameWorkspacePath(oldPath, newPath, workspaceRoot);
      // Refresh parent
      await loadDirectory(parentDir);
      // If the renamed file was active, update selection
      if (activeFile === oldPath) onFileSelect(newPath);
    } catch (err) {
      console.error('Failed to rename:', err);
    }
    setRenaming(null);
    setRenameValue('');
  }, [renaming, renameValue, workspaceRoot, activeFile, loadDirectory, onFileSelect]);

  const handleDelete = useCallback(async (path: string) => {
    if (!workspaceRoot) return;
    try {
      await deleteWorkspacePath(path, workspaceRoot);
      // Refresh parent directory
      const parentDir = path.split(/[\\/]/).slice(0, -1).join(path.includes('\\') ? '\\' : '/');
      await loadDirectory(parentDir || workspaceRoot);
    } catch (err) {
      console.error('Failed to delete:', err);
    }
    setConfirmDelete(null);
  }, [workspaceRoot, loadDirectory]);

  const handleContextMenu = useCallback((e: React.MouseEvent, path: string, type: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, path, type });
  }, []);

  const recentProjects = getRecentProjects();

  if (!workspaceRoot) {
    return (
      <div className="flex flex-col h-full bg-[#0D0D0D] border-r border-[#242424]">
        <div className="p-3 border-b border-[#242424]">
          <h2 className="text-sm font-semibold text-white">Explorer</h2>
        </div>
        <div className="flex-1 flex flex-col p-4 gap-3">
          <button
            onClick={handleOpenFolder}
            className="w-full px-4 py-3 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-xl text-sm font-medium transition-all flex items-center justify-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
              />
            </svg>
            <span>Open Folder</span>
          </button>
          {recentProjects.length > 0 && (
            <div className="space-y-1">
              <h3 className="text-[10px] uppercase tracking-wider text-[#888] font-medium px-1">Recent</h3>
              {recentProjects.map((path) => {
                const name = path.split(/[\\/]/).pop() || path;
                return (
                  <div key={path} className="group flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-[#1C1C1C] transition-colors cursor-pointer">
                    <button
                      onClick={async () => {
                        addRecentProject(path);
                        onFolderOpen(path);
                        setExpandedDirs(new Set([path]));
                      }}
                      className="flex-1 min-w-0 flex items-center gap-2 text-left"
                    >
                      <FolderIcon size={14} />
                      <span className="text-xs text-[#B1ADA1] truncate" title={path}>{name}</span>
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); removeRecentProject(path); setRefreshKey((k) => k + 1); }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 text-[#666] hover:text-[#E07070] transition-all"
                      title="Remove"
                    >
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  const workspaceName = workspaceRoot.split(/[\\/]/).pop() || workspaceRoot;

  return (
    <div className="flex flex-col h-full bg-[#0D0D0D] border-r border-[#242424]">
      {/* Header */}
      <div className="px-3 py-3 border-b border-[#242424]">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.16em] text-[#777]">Workspace</p>
            <h2 className="text-sm font-semibold text-white truncate" title={workspaceRoot}>
              {workspaceName}
            </h2>
          </div>
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => handleCreateFile(workspaceRoot)}
            className="p-1.5 rounded-lg text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A] transition-all"
            title="New File"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </button>
          <button
            onClick={() => handleCreateFolder(workspaceRoot)}
            className="p-1.5 rounded-lg text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A] transition-all"
            title="New Folder"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </button>
          <button
            onClick={handleRefresh}
            className="p-1.5 rounded-lg text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A] transition-all"
            title="Refresh"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
          </button>
          <button
            onClick={handleOpenFolder}
            className="p-1.5 rounded-lg text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A] transition-all"
            title="Open Different Folder"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
              />
            </svg>
          </button>
        </div>
        </div>
      </div>

      {/* File Tree */}
      <div className="flex-1 overflow-y-auto py-2">
        {isLoading && tree.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-[#B1ADA1] text-xs">Loading...</p>
          </div>
        ) : (
          <FileTree
            nodes={tree}
            expandedDirs={expandedDirs}
            activeFile={activeFile}
            onFileSelect={onFileSelect}
            onToggleDir={toggleDir}
            onContextMenu={handleContextMenu}
            renaming={renaming}
            renameValue={renameValue}
            renameInputRef={renameInputRef}
            onRenameValueChange={setRenameValue}
            onRenameSubmit={handleRenameSubmit}
            onRenameCancel={() => setRenaming(null)}
            creating={creating}
            createValue={createValue}
            createInputRef={createInputRef}
            onCreateValueChange={setCreateValue}
            onCreateSubmit={handleCreateSubmit}
            onCreateCancel={() => setCreating(null)}
            depth={0}
          />
        )}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 bg-[#151515] border border-[#333] rounded-lg shadow-xl py-1 min-w-[160px]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.type === 'directory' && (
            <>
              <button
                onClick={() => { handleCreateFile(contextMenu.path); setContextMenu(null); }}
                className="w-full text-left px-3 py-1.5 text-[12px] text-[#D4D4D4] hover:bg-[#2A2A2A] flex items-center gap-2"
              >
                <svg className="w-3.5 h-3.5 text-[#888]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                New File
              </button>
              <button
                onClick={() => { handleCreateFolder(contextMenu.path); setContextMenu(null); }}
                className="w-full text-left px-3 py-1.5 text-[12px] text-[#D4D4D4] hover:bg-[#2A2A2A] flex items-center gap-2"
              >
                <svg className="w-3.5 h-3.5 text-[#888]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                New Folder
              </button>
              <div className="h-px bg-[#333] my-1" />
            </>
          )}
          <button
            onClick={() => { handleRenameStart(contextMenu.path, contextMenu.type); setContextMenu(null); }}
            className="w-full text-left px-3 py-1.5 text-[12px] text-[#D4D4D4] hover:bg-[#2A2A2A] flex items-center gap-2"
          >
            <svg className="w-3.5 h-3.5 text-[#888]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
            </svg>
            Rename
          </button>
          <button
            onClick={() => { setConfirmDelete({ path: contextMenu.path, type: contextMenu.type }); setContextMenu(null); }}
            className="w-full text-left px-3 py-1.5 text-[12px] text-[#E07070] hover:bg-[#2A2A2A] flex items-center gap-2"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
            Delete
          </button>
        </div>
      )}

      {/* Delete confirmation dialog */}
      {confirmDelete && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-[#1C1C1C] border border-[#333] rounded-xl p-4 max-w-[280px] w-full shadow-2xl">
            <h3 className="text-sm font-medium text-white mb-2">Confirm Delete</h3>
            <p className="text-xs text-[#B1ADA1] mb-4">
              Are you sure you want to delete <span className="text-[#D4D4D4] font-mono">{confirmDelete.path.split(/[\\/]/).pop()}</span>?
              {confirmDelete.type === 'directory' && <span className="text-[#E07070]"> This will delete all contents recursively.</span>}
            </p>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setConfirmDelete(null)}
                className="px-3 py-1.5 text-xs bg-[#2A2A2A] hover:bg-[#3A3A3A] text-[#B1ADA1] rounded-lg transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDelete(confirmDelete.path)}
                className="px-3 py-1.5 text-xs bg-[#E07070]/20 hover:bg-[#E07070]/30 text-[#E07070] rounded-lg transition-all"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

interface FileTreeProps {
  nodes: FileNode[];
  expandedDirs: Set<string>;
  activeFile: string | null;
  onFileSelect: (path: string) => void;
  onToggleDir: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, path: string, type: string) => void;
  renaming: { path: string; type: string } | null;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement>;
  onRenameValueChange: (value: string) => void;
  onRenameSubmit: () => void;
  onRenameCancel: () => void;
  creating: { parentPath: string; type: 'file' | 'directory' } | null;
  createValue: string;
  createInputRef: React.RefObject<HTMLInputElement>;
  onCreateValueChange: (value: string) => void;
  onCreateSubmit: () => void;
  onCreateCancel: () => void;
  depth: number;
}

function FileTree({
  nodes,
  expandedDirs,
  activeFile,
  onFileSelect,
  onToggleDir,
  onContextMenu,
  renaming,
  renameValue,
  renameInputRef,
  onRenameValueChange,
  onRenameSubmit,
  onRenameCancel,
  creating,
  createValue,
  createInputRef,
  onCreateValueChange,
  onCreateSubmit,
  onCreateCancel,
  depth,
}: FileTreeProps) {
  return (
    <div>
      {nodes.map((node) => {
        const isExpanded = expandedDirs.has(node.path);
        const isActive = activeFile === node.path;
        const paddingLeft = 8 + depth * 16;
        const isRenaming = renaming?.path === node.path;

        if (node.type === 'directory') {
          return (
            <div key={node.path}>
              {isRenaming ? (
                <div style={{ paddingLeft }} className="flex items-center gap-1 px-2 py-[3px]">
                  <FolderIcon open={isExpanded} size={14} className="mr-1" />
                  <input
                    ref={renameInputRef}
                    value={renameValue}
                    onChange={(e) => onRenameValueChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onRenameSubmit();
                      if (e.key === 'Escape') onRenameCancel();
                    }}
                    onBlur={onRenameSubmit}
                    className="flex-1 bg-[#1C1C1C] border border-[#C15F3C] text-[13px] text-white rounded px-1 py-0 focus:outline-none"
                  />
                </div>
              ) : (
                <button
                  onClick={() => onToggleDir(node.path)}
                  onContextMenu={(e) => onContextMenu(e, node.path, 'directory')}
                  className="w-full text-left px-2 py-1 text-[13px] hover:bg-[#181818] transition-colors flex items-center gap-1 group"
                  style={{ paddingLeft }}
                >
                  <svg
                    className={`w-3 h-3 text-[#707070] group-hover:text-[#B1ADA1] transition-transform flex-shrink-0 ${
                      isExpanded ? 'rotate-90' : ''
                    }`}
                    fill="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path d="M8 5v14l11-7z" />
                  </svg>
                  <FolderIcon open={isExpanded} size={14} className="mr-1" />
                  <span className="text-[#CCCCCC] truncate">{node.name}</span>
                </button>
              )}
              {isExpanded && node.children && (
                <FileTree
                  nodes={node.children}
                  expandedDirs={expandedDirs}
                  activeFile={activeFile}
                  onFileSelect={onFileSelect}
                  onToggleDir={onToggleDir}
                  onContextMenu={onContextMenu}
                  renaming={renaming}
                  renameValue={renameValue}
                  renameInputRef={renameInputRef}
                  onRenameValueChange={onRenameValueChange}
                  onRenameSubmit={onRenameSubmit}
                  onRenameCancel={onRenameCancel}
                  creating={creating}
                  createValue={createValue}
                  createInputRef={createInputRef}
                  onCreateValueChange={onCreateValueChange}
                  onCreateSubmit={onCreateSubmit}
                  onCreateCancel={onCreateCancel}
                  depth={depth + 1}
                />
              )}
              {/* Inline create input at the top of an expanded directory */}
              {isExpanded && creating?.parentPath === node.path && (
                <div style={{ paddingLeft: paddingLeft + 16 }} className="flex items-center gap-1 px-2 py-[3px]">
                  {creating.type === 'directory' ? (
                    <FolderIcon open={false} size={14} className="mr-1" />
                  ) : (
                    <FileIcon name={createValue || 'untitled'} size={14} />
                  )}
                  <input
                    ref={createInputRef}
                    value={createValue}
                    onChange={(e) => onCreateValueChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onCreateSubmit();
                      if (e.key === 'Escape') onCreateCancel();
                    }}
                    onBlur={onCreateSubmit}
                    placeholder={creating.type === 'file' ? 'filename.ts' : 'folder name'}
                    className="flex-1 bg-[#181818] border border-[#C15F3C] text-[13px] text-white rounded px-1 py-0 focus:outline-none placeholder-[#555]"
                  />
                </div>
              )}
            </div>
          );
        }

        return (
          <div key={node.path}>
            {isRenaming ? (
              <div style={{ paddingLeft: paddingLeft + 16 }} className="flex items-center gap-2 px-2 py-[3px]">
                <FileIcon name={renameValue || node.name} size={14} />
                <input
                  ref={renameInputRef}
                  value={renameValue}
                  onChange={(e) => onRenameValueChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onRenameSubmit();
                    if (e.key === 'Escape') onRenameCancel();
                  }}
                  onBlur={onRenameSubmit}
                  className="flex-1 bg-[#1C1C1C] border border-[#C15F3C] text-[13px] text-white rounded px-1 py-0 focus:outline-none"
                />
              </div>
            ) : (
              <button
                onClick={() => onFileSelect(node.path)}
                onContextMenu={(e) => onContextMenu(e, node.path, 'file')}
                className={`w-full text-left px-2 py-[3px] text-[13px] transition-colors flex items-center gap-2 group ${
                  isActive
                    ? 'bg-[#232323] text-white border-l-2 border-[#C15F3C]'
                    : 'hover:bg-[#181818] text-[#CCCCCC] border-l-2 border-transparent'
                }`}
                style={{ paddingLeft: paddingLeft + 16 }}
                title={node.name}
              >
                <FileIcon name={node.name} size={14} />
                <span className="truncate">{node.name}</span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function insertChildren(
  tree: FileNode[],
  dirPath: string,
  children: FileNode[]
): FileNode[] {
  return tree.map((node) => {
    if (node.path === dirPath && node.type === 'directory') {
      return { ...node, children };
    }
    if (node.children) {
      return { ...node, children: insertChildren(node.children, dirPath, children) };
    }
    return node;
  });
}
