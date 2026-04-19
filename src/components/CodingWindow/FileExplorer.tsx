import { useState, useCallback, useEffect } from 'react';
import { listWorkspaceFiles, openFolderDialog } from '../../lib/coding/tauri';
import type { FileNode } from '../../lib/coding/types';
import { getFileIcon } from '../../lib/coding/types';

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

  if (!workspaceRoot) {
    return (
      <div className="flex flex-col h-full bg-[#111111] border-r border-[#2A2A2A]">
        <div className="p-3 border-b border-[#2A2A2A]">
          <h2 className="text-sm font-medium text-white">Explorer</h2>
        </div>
        <div className="flex-1 flex items-center justify-center p-4">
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
            <span className="flex-shrink-0 text-xs">{getFileIcon(node.name)}</span>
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
