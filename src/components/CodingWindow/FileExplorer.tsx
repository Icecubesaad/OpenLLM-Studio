import { useState, useCallback, useEffect } from 'react';
import { listWorkspaceFiles, openFolderDialog } from '../../lib/coding/tauri';
import { getRecentProjects, addRecentProject, removeRecentProject } from '../../lib/coding/workspace';
import type { FileNode } from '../../lib/coding/types';
import { getFileIcon, getFileColor } from '../../lib/coding/types';

/** Colored file extension badge */
function FileBadge({ name }: { name: string }) {
  const label = getFileIcon(name);
  const { bg, text } = getFileColor(name);
  return (
    <span
      className="inline-flex items-center justify-center rounded font-bold leading-none select-none flex-shrink-0"
      style={{
        backgroundColor: bg,
        color: text,
        fontSize: '9px',
        minWidth: '20px',
        height: '14px',
        padding: '0px 3px',
        letterSpacing: '0.02em',
      }}
      title={name}
    >
      {label}
    </span>
  );
}

interface FileExplorerProps {
  workspaceRoot: string | null;
  activeFile: string | null;
  onFileSelect: (path: string) => void;
  onFolderOpen: (path: string) => void;
}

export function FileExplorer({
  workspaceRoot,
  activeFile,
  onFileSelect,
  onFolderOpen,
}: FileExplorerProps) {
  const [tree, setTree] = useState<FileNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [, setRefreshKey] = useState(0);

  // Auto-load root when workspaceRoot changes
  useEffect(() => {
    if (workspaceRoot) {
      setExpandedDirs(new Set([workspaceRoot]));
      loadDirectory(workspaceRoot);
    } else {
      setTree([]);
    }
  }, [workspaceRoot]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!workspaceRoot) return;
      setIsLoading(true);
      try {
        const nodes = await listWorkspaceFiles(dirPath, workspaceRoot);
        if (dirPath === workspaceRoot) {
          setTree(nodes);
        } else {
          // Update the tree by inserting children into the expanded directory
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
        await loadDirectory(folder);
      }
    } catch (err) {
      console.error('Failed to open folder:', err);
    }
  }, [onFolderOpen, loadDirectory]);

  const toggleDir = useCallback(
    async (dirPath: string) => {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) {
          next.delete(dirPath);
        } else {
          next.add(dirPath);
          // Load children if not already loaded
          loadDirectory(dirPath);
        }
        return next;
      });
    },
    [loadDirectory]
  );

  // Reload root when workspaceRoot changes
  const handleRefresh = useCallback(() => {
    if (workspaceRoot) {
      setExpandedDirs(new Set([workspaceRoot]));
      loadDirectory(workspaceRoot);
    }
  }, [workspaceRoot, loadDirectory]);

  const recentProjects = getRecentProjects();

  if (!workspaceRoot) {
    return (
      <div className="flex flex-col h-full bg-[#111111] border-r border-[#2A2A2A]">
        <div className="p-3 border-b border-[#2A2A2A]">
          <h2 className="text-sm font-medium text-white">Explorer</h2>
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
                  <div key={path} className="group flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-[#1C1C1C] transition-colors cursor-pointer">
                    <button
                      onClick={async () => {
                        addRecentProject(path);
                        onFolderOpen(path);
                        setExpandedDirs(new Set([path]));
                        await loadDirectory(path);
                      }}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                    >
                      <span className="text-xs">📁</span>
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
    <div className="flex flex-col h-full bg-[#111111] border-r border-[#2A2A2A]">
      {/* Header */}
      <div className="p-3 border-b border-[#2A2A2A] flex items-center justify-between">
        <h2 className="text-sm font-medium text-white truncate" title={workspaceRoot}>
          {workspaceName}
        </h2>
        <div className="flex items-center gap-1">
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

      {/* File Tree */}
      <div className="flex-1 overflow-y-auto py-1">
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
            depth={0}
          />
        )}
      </div>
    </div>
  );
}

interface FileTreeProps {
  nodes: FileNode[];
  expandedDirs: Set<string>;
  activeFile: string | null;
  onFileSelect: (path: string) => void;
  onToggleDir: (path: string) => void;
  depth: number;
}

function FileTree({
  nodes,
  expandedDirs,
  activeFile,
  onFileSelect,
  onToggleDir,
  depth,
}: FileTreeProps) {
  return (
    <div>
      {nodes.map((node) => {
        const isExpanded = expandedDirs.has(node.path);
        const isActive = activeFile === node.path;
        const paddingLeft = 8 + depth * 16;

        if (node.type === 'directory') {
          return (
            <div key={node.path}>
              <button
                onClick={() => onToggleDir(node.path)}
                className="w-full text-left px-2 py-1 text-sm hover:bg-[#1C1C1C] transition-colors flex items-center gap-1.5 group"
                style={{ paddingLeft }}
              >
                <svg
                  className={`w-3 h-3 text-[#B1ADA1] transition-transform flex-shrink-0 ${
                    isExpanded ? 'rotate-90' : ''
                  }`}
                  fill="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path d="M8 5v14l11-7z" />
                </svg>
                <span className="text-[#B1ADA1] flex-shrink-0">
                  {isExpanded ? '📂' : '📁'}
                </span>
                <span className="text-[#D4D4D4] truncate">{node.name}</span>
              </button>
              {isExpanded && node.children && (
                <FileTree
                  nodes={node.children}
                  expandedDirs={expandedDirs}
                  activeFile={activeFile}
                  onFileSelect={onFileSelect}
                  onToggleDir={onToggleDir}
                  depth={depth + 1}
                />
              )}
            </div>
          );
        }

        return (
          <button
            key={node.path}
            onClick={() => onFileSelect(node.path)}
            className={`w-full text-left px-2 py-1 text-sm transition-colors flex items-center gap-1.5 ${
              isActive
                ? 'bg-[#1C1C1C] border-l-2 border-[#C15F3C]'
                : 'hover:bg-[#1C1C1C]'
            }`}
            style={{ paddingLeft }}
          >
            <FileBadge name={node.name} />
            <span
              className={`truncate ${
                isActive ? 'text-white' : 'text-[#B1ADA1]'
              }`}
            >
              {node.name}
            </span>
          </button>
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
