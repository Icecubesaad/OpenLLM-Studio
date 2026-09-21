import { useState, useCallback, useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { listWorkspaceFiles, openFolderDialog, createWorkspaceDirectory, deleteWorkspacePath, renameWorkspacePath, duplicateWorkspacePath, writeWorkspaceFile, startWorkspaceWatch, stopWorkspaceWatch } from '../../lib/coding/tauri';
import { getRecentProjects, addRecentProject } from '../../lib/coding/workspace';
import { forgetProjectLocally } from '../../lib/coding/projectLocalState';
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
  const [activeDir, setActiveDir] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; path: string; type: string } | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; type: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [creating, setCreating] = useState<{ parentPath: string; type: 'file' | 'directory' } | null>(null);
  const [createValue, setCreateValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{ path: string; type: string } | null>(null);
  const [showHiddenFiles, setShowHiddenFiles] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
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

  // Start native file watcher when workspace opens; refresh instantly on changes
  useEffect(() => {
    if (!workspaceRoot) return;
    let unlisten: UnlistenFn | undefined;

    (async () => {
      try {
        await startWorkspaceWatch(workspaceRoot);
        unlisten = await listen('workspace-changed', () => {
          handleRefresh();
        });
      } catch (e) {
        console.error('[FileExplorer] Failed to start file watcher:', e);
      }
    })();

    return () => {
      (async () => {
        try {
          if (unlisten) unlisten();
          await stopWorkspaceWatch(workspaceRoot);
        } catch {
          // ignore
        }
      })();
    };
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
        
        // Normalize paths to ignore Windows UNC prefix (\\?\) and unify slashes for robust comparison
        const normDir = dirPath.replace(/^\\\\\\?\\\\/, '').replace(/\\/g, '/').toLowerCase();
        const normRoot = workspaceRoot.replace(/^\\\\\\?\\\\/, '').replace(/\\/g, '/').toLowerCase();

        if (normDir === normRoot) {
          setTree((prev) => {
            return nodes.map(newNode => {
              const existing = prev.find(p => p.path === newNode.path);
              if (existing && existing.children) {
                return { ...newNode, children: existing.children };
              }
              return newNode;
            });
          });
        } else {
          setTree((prev) => insertChildren(prev, dirPath, nodes));
        }
    } catch (err) {
      console.error('Failed to load directory:', err);
      setActionError(`Could not read the folder. Check that it still exists on disk.`);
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
      setActiveDir(dirPath);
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
      // Always reload root so root-level changes (agent deletions, etc.) are visible
      loadDirectory(workspaceRoot);
      // Reload all currently expanded directories to pick up file system changes
      setExpandedDirs((prev) => {
        for (const dir of prev) {
          if (dir !== workspaceRoot) {
            loadDirectory(dir);
          }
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
    if (parentPath !== workspaceRoot) {
      setExpandedDirs((prev) => {
        if (prev.has(parentPath)) return prev;
        const next = new Set(prev);
        next.add(parentPath);
        loadDirectory(parentPath);
        return next;
      });
    }
  }, [workspaceRoot, loadDirectory]);

  const handleCreateFolder = useCallback((parentPath: string) => {
    setCreating({ parentPath, type: 'directory' });
    setCreateValue('');
    if (parentPath !== workspaceRoot) {
      setExpandedDirs((prev) => {
        if (prev.has(parentPath)) return prev;
        const next = new Set(prev);
        next.add(parentPath);
        loadDirectory(parentPath);
        return next;
      });
    }
  }, [workspaceRoot, loadDirectory]);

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
      setActionError(`Failed to create: ${err instanceof Error ? err.message : String(err)}`);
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
      // Remove stale node so the old name doesn't linger, then reload parent
      setTree((prev) => removeNode(prev, oldPath));
      await loadDirectory(parentDir);
      // Update expanded directories: swap old path for new, drop stale descendants
      setExpandedDirs((prev) => {
        const next = new Set<string>();
        const sep = oldPath.includes('\\') ? '\\' : '/';
        for (const dir of prev) {
          if (dir === oldPath) {
            next.add(newPath);
          } else if (dir.startsWith(oldPath + sep)) {
            // skip: children under old path are no longer valid
          } else {
            next.add(dir);
          }
        }
        return next;
      });
      // If the renamed file/folder was active, update selection
      if (activeFile === oldPath) {
        onFileSelect(newPath);
      } else if (activeFile && activeFile.startsWith(oldPath + sep)) {
        const suffix = activeFile.slice(oldPath.length);
        onFileSelect(newPath + suffix);
      }
    } catch (err) {
      console.error('Failed to rename:', err);
      setActionError(`Failed to rename: ${err instanceof Error ? err.message : String(err)}`);
    }
    setRenaming(null);
    setRenameValue('');
  }, [renaming, renameValue, workspaceRoot, activeFile, loadDirectory, onFileSelect]);

  const handleDelete = useCallback(async (path: string) => {
    if (!workspaceRoot) return;
    try {
      await deleteWorkspacePath(path, workspaceRoot);
      // Refresh parent directory
      const parentDir = path.split(/[\/]/).slice(0, -1).join(path.includes('\\') ? '\\' : '/');
      await loadDirectory(parentDir || workspaceRoot);
      // If a deleted directory was expanded, remove it so future refreshes don't fail
      setExpandedDirs((prev) => {
        if (prev.has(path)) {
          const next = new Set(prev);
          next.delete(path);
          return next;
        }
        return prev;
      });
    } catch (err) {
      console.error('Failed to delete:', err);
      setActionError(`Failed to delete: ${err instanceof Error ? err.message : String(err)}`);
    }
    setConfirmDelete(null);
  }, [workspaceRoot, loadDirectory]);

  const handleDuplicate = useCallback(async (path: string) => {
    if (!workspaceRoot) return;
    try {
      const newPath = await duplicateWorkspacePath(path, workspaceRoot);
      // Refresh the parent directory so the duplicate appears.
      const parentDir = newPath.split(/[\\/]/).slice(0, -1).join(newPath.includes('\\') ? '\\' : '/');
      await loadDirectory(parentDir || workspaceRoot);
    } catch (err) {
      console.error('Failed to duplicate:', err);
      setActionError(`Failed to duplicate: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [workspaceRoot, loadDirectory]);

  const getRelativePath = useCallback((fullPath: string): string => {
    if (!workspaceRoot) return fullPath;
    const normFull = fullPath.replace(/\\/g, '/');
    const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normFull.toLowerCase() === normRoot.toLowerCase()) return '';
    if (normFull.toLowerCase().startsWith(normRoot.toLowerCase() + '/')) {
      return normFull.slice(normRoot.length + 1);
    }
    return fullPath;
  }, [workspaceRoot]);

  const handleContextMenu = useCallback((e: React.MouseEvent, path: string, type: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, path, type });
    if (type === 'directory') setActiveDir(path);
  }, []);

  const recentProjects = getRecentProjects();

  if (!workspaceRoot) {
    return (
      <div className="flex flex-col h-full bg-[#0D0D0D] border-r border-[rgba(250,249,245,0.07)]">
        <div className="p-3 border-b border-[rgba(250,249,245,0.07)]">
          <h2 className="text-sm font-semibold text-white">Explorer</h2>
        </div>
        <div className="flex-1 flex flex-col p-4 gap-3">
          <button
            onClick={handleOpenFolder}
            className="click-scale w-full px-4 py-3 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-xl text-sm font-medium transition-all flex items-center justify-center gap-2"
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
              <h3 className="text-[10px] uppercase tracking-wider text-[#a09d96] font-medium px-1">Recent</h3>
              {recentProjects.map((path) => {
                const name = path.split(/[\\/]/).pop() || path;
                return (
                  <div key={path} className="click-scale group flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-[#1f1e1b] transition-colors cursor-pointer">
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
                      onClick={(e) => { e.stopPropagation(); forgetProjectLocally(path); setRefreshKey((k) => k + 1); }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 text-[#6c6a64] hover:text-[#E07070] transition-all"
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

  const handleDropFile = useCallback(async (sourcePath: string, targetDir: string) => {
    if (!workspaceRoot || sourcePath === targetDir) return;
    const fileName = sourcePath.split(/[\\/]/).pop() || '';
    const sep = targetDir.includes('\\') ? '\\' : '/';
    const newPath = targetDir + sep + fileName;
    if (newPath === sourcePath) return;
    try {
      await renameWorkspacePath(sourcePath, newPath, workspaceRoot);
      handleRefresh();
    } catch (err) {
      console.error('Failed to move file:', err);
      setActionError(`Failed to move: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [workspaceRoot, handleRefresh]);

  const handleFileSelectDir = useCallback((path: string) => {
    const parentDir = path.split(/[\\/]/).slice(0, -1).join(path.includes('\\') ? '\\' : '/');
    setActiveDir(parentDir);
    onFileSelect(path);
  }, [onFileSelect]);

  const workspaceName = workspaceRoot.split(/[\\/]/).pop() || workspaceRoot;

  return (
    <div className="flex flex-col h-full bg-transparent overflow-hidden">
      {actionError && (
        <div
          role="alert"
          className="mx-2 mt-2 px-2 py-1.5 rounded text-[11px] bg-[#3a1f1f] text-[#ff9999] border border-[#7a3030] flex items-start justify-between gap-2"
        >
          <span>{actionError}</span>
          <button
            type="button"
            className="text-[#a09d96] hover:text-white shrink-0"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}
      {/* Header */}
      <div className="px-3 py-2.5 flex items-center justify-between">
        <div className="flex items-center justify-between w-full">
          <h2 className="text-[15px] font-medium text-[#E0E0E0] tracking-wide">
            Explorer
          </h2>
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => handleCreateFile(activeDir || workspaceRoot)}
              className="click-scale p-1.5 rounded-lg text-[#a09d96] hover:text-white hover:bg-[#2A2A30] transition-all"
              title="New File"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>
            </button>
            <button
              onClick={() => handleCreateFolder(activeDir || workspaceRoot)}
              className="click-scale p-1.5 rounded-lg text-[#a09d96] hover:text-white hover:bg-[#2A2A30] transition-all"
              title="New Folder"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>
            </button>
            <button
              onClick={() => setShowHiddenFiles((prev) => !prev)}
              className={`click-scale p-1.5 rounded-lg transition-all ${
                showHiddenFiles
                  ? 'text-[#C15F3C] bg-[#1C1C1C]'
                  : 'text-[#a09d96] hover:text-white hover:bg-[#2A2A30]'
              }`}
              title={showHiddenFiles ? 'Hide hidden files' : 'Show hidden files'}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
            <button
              onClick={() => setExpandedDirs(new Set(workspaceRoot ? [workspaceRoot] : []))}
              className="click-scale p-1.5 rounded-lg text-[#a09d96] hover:text-white hover:bg-[#2A2A30] transition-all"
              title="Collapse all folders"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>
            </button>
            <button
              onClick={handleRefresh}
              className="click-scale p-1.5 rounded-lg text-[#a09d96] hover:text-white hover:bg-[#2A2A30] transition-all"
              title="Refresh"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </div>

      {/* File Tree */}
      <div className="flex-1 overflow-y-auto py-2">
        {/* Inline create input at root/nested level (triggered by header buttons) */}
        {creating && creating.parentPath === workspaceRoot && (
          <div className="flex items-center gap-1.5 px-3 py-[2px] mb-0.5">
            {creating.type === 'directory' ? (
              <FolderIcon open={false} size={14} />
            ) : (
              <FileIcon name={createValue || 'untitled'} size={14} />
            )}
            <input
              ref={createInputRef}
              value={createValue}
              onChange={(e) => setCreateValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateSubmit();
                if (e.key === 'Escape') { setCreating(null); setCreateValue(''); }
              }}
              onBlur={handleCreateSubmit}
              placeholder={creating.type === 'file' ? 'filename.ts' : 'folder name'}
              className="flex-1 bg-[#1f1e1b] border border-[#C15F3C] text-[12px] text-white rounded px-1.5 py-0.5 focus:outline-none placeholder-[#555]"
            />
          </div>
        )}
        {isLoading && tree.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-[#B1ADA1] text-xs">Loading...</p>
          </div>
        ) : (
          <FileTree
            nodes={[
              {
                name: workspaceName,
                path: workspaceRoot,
                type: 'directory',
                children: showHiddenFiles ? tree : filterHiddenNodes(tree),
              }
            ]}
            expandedDirs={expandedDirs}
            activeFile={activeFile}
            onFileSelect={handleFileSelectDir}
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
            onDropFile={handleDropFile}
            depth={0}
            rootPath={workspaceRoot}
          />
        )}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 bg-[#151515] border border-[rgba(250,249,245,0.10)] rounded-lg shadow-xl py-1 min-w-[160px] animate-rise-in"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.type === 'directory' && (
            <>
              <button
                onClick={() => { handleCreateFile(contextMenu.path); setContextMenu(null); }}
                className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#e8e4dc] hover:bg-[#252320] flex items-center gap-2"
              >
                <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                New File
              </button>
              <button
                onClick={() => { handleCreateFolder(contextMenu.path); setContextMenu(null); }}
                className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#e8e4dc] hover:bg-[#252320] flex items-center gap-2"
              >
                <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 13h6m-3-3v6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                New Folder
              </button>
              <div className="h-px bg-[#333] my-1" />
            </>
          )}
          <button
            onClick={() => { handleRenameStart(contextMenu.path, contextMenu.type); setContextMenu(null); }}
            className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#e8e4dc] hover:bg-[#252320] flex items-center gap-2"
          >
            <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
            </svg>
            Rename
          </button>
          <button
            onClick={() => { handleDuplicate(contextMenu.path); setContextMenu(null); }}
            className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#e8e4dc] hover:bg-[#252320] flex items-center gap-2"
          >
            <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15V5a2 2 0 012-2h10" />
            </svg>
            Duplicate
          </button>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(contextMenu.path);
              } catch { /* ignore */ }
              setContextMenu(null);
            }}
            className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#e8e4dc] hover:bg-[#252320] flex items-center gap-2"
          >
            <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            Copy Path
          </button>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(getRelativePath(contextMenu.path));
              } catch { /* ignore */ }
              setContextMenu(null);
            }}
            className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#e8e4dc] hover:bg-[#252320] flex items-center gap-2"
          >
            <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
            </svg>
            Copy Relative Path
          </button>
          <button
            onClick={() => { setConfirmDelete({ path: contextMenu.path, type: contextMenu.type }); setContextMenu(null); }}
            className="click-scale w-full text-left px-3 py-1.5 text-[12px] text-[#E07070] hover:bg-[#252320] flex items-center gap-2"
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
          <div className="bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] rounded-xl p-4 max-w-[280px] w-full shadow-2xl animate-rise-in">
            <h3 className="text-sm font-medium text-white mb-2">Confirm Delete</h3>
            <p className="text-xs text-[#B1ADA1] mb-4">
              Are you sure you want to delete <span className="text-[#e8e4dc] font-mono">{confirmDelete.path.split(/[\\/]/).pop()}</span>?
              {confirmDelete.type === 'directory' && <span className="text-[#E07070]"> This will delete all contents recursively.</span>}
            </p>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setConfirmDelete(null)}
                className="click-scale px-3 py-1.5 text-xs bg-[#2A2A2A] hover:bg-[#3A3A3A] text-[#B1ADA1] rounded-lg transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDelete(confirmDelete.path)}
                className="click-scale px-3 py-1.5 text-xs bg-[#E07070]/20 hover:bg-[#E07070]/30 text-[#E07070] rounded-lg transition-all"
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
  /** Root workspace path — inline create input is suppressed for this node (shown at container level instead) */
  rootPath?: string;
  /** Called when a file/folder is dragged and dropped onto a directory to move it */
  onDropFile?: (sourcePath: string, targetDir: string) => Promise<void>;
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
  rootPath,
  onDropFile,
}: FileTreeProps) {
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, path: string) => {
    e.dataTransfer.setData('text/plain', path);
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, path: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverPath(path);
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);
    const sourcePath = e.dataTransfer.getData('text/plain');
    if (!sourcePath) return;
    await onDropFile?.(sourcePath, targetDir);
  }, [onDropFile]);

  const handleRootDragOver = useCallback((e: React.DragEvent) => {
    if (!rootPath) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverPath(rootPath);
  }, [rootPath]);

  const handleRootDrop = useCallback(async (e: React.DragEvent) => {
    if (!rootPath) return;
    e.preventDefault();
    setDragOverPath(null);
    const sourcePath = e.dataTransfer.getData('text/plain');
    if (!sourcePath) return;
    // If the drop already happened on a child, the child's stopPropagation
    // prevented this from firing. So reaching here means the drop landed on
    // empty space within the tree — move to the workspace root.
    await onDropFile?.(sourcePath, rootPath);
  }, [rootPath, onDropFile]);

  return (
    <div
      onDragOver={handleRootDragOver}
      onDrop={handleRootDrop}
      className="min-h-[60px]"
    >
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
                    className="flex-1 bg-[#1f1e1b] border border-[#C15F3C] text-[13px] text-white rounded px-1 py-0 focus:outline-none"
                  />
                </div>
              ) : (
                <div className="px-2">
                  <div
                    draggable
                    onClick={() => onToggleDir(node.path)}
                    onContextMenu={(e) => onContextMenu(e, node.path, 'directory')}
                    onDragStart={(e) => handleDragStart(e, node.path)}
                    onDragOver={(e) => handleDragOver(e, node.path)}
                    onDragLeave={() => setDragOverPath(null)}
                    onDrop={(e) => handleDrop(e, node.path)}
                    className={`cursor-pointer w-full text-left px-2 py-[2px] text-[12px] rounded-[6px] transition-colors flex items-center gap-1.5 group ${
                      dragOverPath === node.path
                        ? 'bg-[#C15F3C]/20 ring-1 ring-[#C15F3C]/40'
                        : 'hover:bg-[#2A2A30]'
                    }`}
                    style={{ paddingLeft }}
                  >
                    <svg
                      className={`w-[12px] h-[12px] text-[#808080] group-hover:text-[#bbbbbb] transition-transform duration-150 flex-shrink-0 ${
                        isExpanded ? 'rotate-0' : '-rotate-90'
                      }`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      viewBox="0 0 24 24"
                    >
                      <polyline points="6 9 12 15 18 9"></polyline>
                    </svg>
                    <FolderIcon open={isExpanded} size={14} />
                    <span className="text-[#C8C8C8] truncate">{node.name}</span>
                  </div>
                </div>
              )}
              {/* Expanded children */}
              {isExpanded && node.children && (
                <div className="animate-fade-in-soft">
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
                    onDropFile={onDropFile}
                    depth={depth + 1}
                    rootPath={rootPath}
                  />
                </div>
              )}
              {/* Inline create input at the top of an expanded directory (suppressed for root — shown at container level) */}
              {isExpanded && creating?.parentPath === node.path && node.path !== rootPath && (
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
                    className="flex-1 bg-[#1f1e1b] border border-[#C15F3C] text-[13px] text-white rounded px-1 py-0 focus:outline-none placeholder-[#555]"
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
                  className="flex-1 bg-[#1f1e1b] border border-[#C15F3C] text-[13px] text-white rounded px-1 py-0 focus:outline-none"
                />
              </div>
            ) : (
              <div className="px-2">
                <div
                  draggable
                  onClick={() => onFileSelect(node.path)}
                  onContextMenu={(e) => onContextMenu(e, node.path, 'file')}
                  onDragStart={(e) => handleDragStart(e, node.path)}
                  className={`cursor-pointer w-full text-left px-2 py-[3px] text-[12px] transition-colors flex items-center gap-1.5 group rounded-[5px] ${
                    isActive
                      ? 'bg-[#C15F3C]/15 text-white font-medium ring-1 ring-inset ring-[#C15F3C]/30'
                      : 'hover:bg-[#2A2A30] text-[#A0A0A0] hover:text-[#E0E0E0]'
                  }`}
                  style={{ paddingLeft: paddingLeft + 24 }}
                  title={node.name}
                >
                  <FileIcon name={node.name} size={14} />
                  <span className="truncate">{node.name}</span>
                </div>
              </div>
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
      const mergedChildren = children.map(newChild => {
        const existingChild = (node.children || []).find(c => c.path === newChild.path);
        if (existingChild && existingChild.children) {
          return { ...newChild, children: existingChild.children };
        }
        return newChild;
      });
      return { ...node, children: mergedChildren };
    }
    if (node.children) {
      return { ...node, children: insertChildren(node.children, dirPath, children) };
    }
    return node;
  });
}

function removeNode(tree: FileNode[], path: string): FileNode[] {
  return tree
    .filter((node) => node.path !== path)
    .map((node) => {
      if (node.children) {
        return { ...node, children: removeNode(node.children, path) };
      }
      return node;
    });
}

/** Recursively filter out files/folders whose names start with '.' (hidden). */
function filterHiddenNodes(nodes: FileNode[]): FileNode[] {
  return nodes
    .filter((node) => !node.name.startsWith('.'))
    .map((node) => {
      if (node.children) {
        return { ...node, children: filterHiddenNodes(node.children) };
      }
      return node;
    });
}
