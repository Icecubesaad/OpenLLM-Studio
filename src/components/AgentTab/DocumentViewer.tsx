import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { readWorkspaceFile, listWorkspaceFiles } from '../../lib/coding/tauri';
import { FileIcon } from '../../lib/coding/fileIcons';
import { Streamdown } from 'streamdown';

export interface DocTab {
  path: string;
  title: string;
  content?: string;
  isModified?: boolean;
}

interface DocumentViewerProps {
  workspaceRoot: string;
  projectName?: string;
  tabs: DocTab[];
  activeTabPath: string | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onOpenDoc: (path: string, content?: string) => void;
  onOpenInspector: () => void;
  onAddContextFile?: () => void;
}

export function DocumentViewer({
  workspaceRoot,
  projectName = 'OPENLLM',
  tabs,
  activeTabPath,
  onSelectTab,
  onCloseTab,
  onOpenDoc,
  onOpenInspector,
}: DocumentViewerProps) {
  const [activeContent, setActiveContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [availableDocs, setAvailableDocs] = useState<{ path: string; name: string }[]>([]);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [copied, setCopied] = useState(false);
  const filePickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showFilePicker) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (filePickerRef.current && !filePickerRef.current.contains(e.target as Node)) {
        setShowFilePicker(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showFilePicker]);

  // Discover docs in workspace for quick opening
  useEffect(() => {
    // Clear synchronously so a slow project switch never shows documents from
    // the previous workspace in the picker.
    setAvailableDocs([]);
    setShowFilePicker(false);
    if (!workspaceRoot) return;
    let cancelled = false;
    (async () => {
      try {
        const docFiles: { path: string; name: string }[] = [];
        // Check root files
        const rootFiles = await listWorkspaceFiles('', workspaceRoot);
        for (const f of rootFiles) {
          if (f.type !== 'directory' && /\.md$/i.test(f.name)) {
            docFiles.push({ path: f.name, name: f.name });
          }
        }
        // Check docs/ folder
        try {
          const docsFolder = await listWorkspaceFiles('docs', workspaceRoot);
          for (const f of docsFolder) {
            if (f.type !== 'directory' && /\.md$/i.test(f.name)) {
              docFiles.push({ path: `docs/${f.name}`, name: f.name });
            }
          }
        } catch {
          // docs folder may not exist
        }
        if (!cancelled) setAvailableDocs(docFiles);
      } catch {
        if (!cancelled) setAvailableDocs([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);

  // Load content for the active tab
  useEffect(() => {
    if (!activeTabPath) {
      setActiveContent(null);
      setError(null);
      setLoading(false);
      return;
    }

    const currentTab = tabs.find((t) => t.path === activeTabPath);
    if (currentTab?.content !== undefined) {
      setActiveContent(currentTab.content);
      setError(null);
      setLoading(false);
      return;
    }

    if (!workspaceRoot) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    readWorkspaceFile(activeTabPath, workspaceRoot)
      .then((content) => {
        if (cancelled) return;
        setActiveContent(content);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTabPath, tabs, workspaceRoot]);

  const isMarkdown = useMemo(() => {
    if (!activeTabPath) return false;
    return /\.(md|markdown|mdown|mkd)$/i.test(activeTabPath);
  }, [activeTabPath]);

  // Format breadcrumb segments
  const breadcrumbSegments = useMemo(() => {
    if (!activeTabPath) return [projectName];
    const normalized = activeTabPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    return [projectName, ...parts];
  }, [projectName, activeTabPath]);

  const handleCopy = useCallback(async () => {
    if (!activeContent) return;
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  }, [activeContent]);

  return (
    <div className="w-full h-full flex flex-col bg-[#090e14] text-[#d6dfe9] select-text overflow-hidden">
      {/* ─── Top Tabs Strip (Image 2 style) ─── */}
      <div className="flex items-center h-9 px-1.5 bg-[#070b10] border-b border-[rgba(214,228,243,0.06)] overflow-x-auto no-scrollbar gap-1 flex-shrink-0">
        <div
          role="tablist"
          aria-label="Open documents"
          className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar"
        >
          {tabs.map((tab) => {
            const isActive = tab.path === activeTabPath;
            return (
              <div
                key={tab.path}
                className={`group flex items-center gap-1 px-1 py-0.5 rounded-md text-[12px] transition-all duration-150 border max-w-[150px] shrink-0 ${
                  isActive
                    ? 'bg-[#101820] text-[#f0ede6] border-[rgba(214,228,243,0.08)] shadow-sm font-medium'
                    : 'text-[#7a8a9c] hover:text-[#b3c0cd] hover:bg-[rgba(214,228,243,0.03)] border-transparent'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onSelectTab(tab.path)}
                  className="flex items-center gap-1.5 min-w-0 flex-1 px-1.5 py-0.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] rounded"
                  title={tab.path}
                >
                  <FileIcon path={tab.path} className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  <span className="truncate flex-1 min-w-0">
                    {tab.title || tab.path.split(/[\\/]/).pop() || tab.path}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onCloseTab(tab.path)}
                  className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-[#E07070] rounded p-0.5 transition-opacity focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                  title={`Close ${tab.title || tab.path}`}
                  aria-label={`Close ${tab.title || tab.path}`}
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            );
          })}

          {/* Add / open tab button */}
          <div className="relative" ref={filePickerRef}>
            <button
              type="button"
              onClick={() => setShowFilePicker(!showFilePicker)}
              className="flex items-center justify-center w-6 h-6 rounded-md text-[#627181] hover:text-[#d6dfe9] hover:bg-[rgba(214,228,243,0.05)] transition-colors"
              title="Open document / file"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
            </button>

            {/* Quick File Picker dropdown */}
            {showFilePicker && (
              <div
                className="absolute left-0 top-7 z-50 min-w-[200px] max-h-60 overflow-y-auto bg-[#181816] border border-[rgba(214,228,243,0.10)] rounded-lg shadow-xl py-1"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold text-[#627181] uppercase tracking-wider border-b border-[rgba(214,228,243,0.06)]">
                  Available Documents
                </div>
                {availableDocs.length === 0 ? (
                  <div className="px-3 py-2 text-[11px] text-[#627181]">No docs found in project</div>
                ) : (
                  availableDocs.map((doc) => (
                    <button
                      key={doc.path}
                      onClick={() => {
                        onOpenDoc(doc.path);
                        setShowFilePicker(false);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-[#8d9cac] hover:bg-[rgba(214,228,243,0.06)] hover:text-[#eef3f8] transition-colors truncate"
                    >
                      <FileIcon path={doc.path} className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{doc.path}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Action button to switch to Inspector Pane mode (Image 1) */}
        <div className="flex items-center gap-1 shrink-0 pl-1 border-l border-[rgba(214,228,243,0.06)]">
          <button
            type="button"
            onClick={onOpenInspector}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[#8d9cac] hover:text-[#d6dfe9] hover:bg-[rgba(214,228,243,0.06)] transition-colors"
            title="Switch to Inspector Tools (Git, Goal, Progress)"
          >
            <svg className="w-3.5 h-3.5 text-[#f7a41d]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
            </svg>
            <span>Inspector</span>
          </button>
        </div>
      </div>

      {/* ─── Breadcrumb line below tabs (Image 2 style) ─── */}
      {activeTabPath && (
        <div className="flex items-center justify-between px-3 h-7 bg-[#090e14] border-b border-[rgba(214,228,243,0.04)] text-[11px] text-[#627181] flex-shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
            {breadcrumbSegments.map((seg, idx) => (
              <React.Fragment key={idx}>
                {idx > 0 && <span className="text-[#3c3a35]">›</span>}
                <span
                  className={
                    idx === breadcrumbSegments.length - 1
                      ? 'text-[#8d9cac] font-medium truncate'
                      : 'text-[#627181] truncate'
                  }
                >
                  {seg}
                </span>
              </React.Fragment>
            ))}
          </div>

          <div className="flex items-center gap-1 shrink-0 ml-2">
            <button
              type="button"
              onClick={handleCopy}
              className="p-1 rounded text-[#627181] hover:text-[#8d9cac] hover:bg-[rgba(214,228,243,0.04)] transition-colors"
              title={copied ? 'Copied!' : 'Copy document content'}
            >
              {copied ? (
                <svg className="w-3.5 h-3.5 text-[#5fd3b3]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                </svg>
              )}
            </button>
          </div>
        </div>
      )}

      {/* ─── Document Content View ─── */}
      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto p-4 select-text">
        {loading && (
          <div className="flex items-center justify-center h-full text-[12px] text-[#627181]">
            <div className="w-4 h-4 mr-2 border-2 border-[#f7a41d] border-t-transparent rounded-full animate-spin" />
            Loading document…
          </div>
        )}

        {error && (
          <div className="p-4 rounded-lg bg-[rgba(224,112,112,0.08)] border border-[rgba(224,112,112,0.2)] text-[12px] text-[#8d9cac]">
            Failed to read file: {error}
          </div>
        )}

        {!loading && !error && !activeTabPath && (
          <div className="flex flex-col items-center justify-center h-full px-6 text-center">
            <div className="w-12 h-12 rounded-xl bg-[rgba(214,228,243,0.03)] border border-[rgba(214,228,243,0.06)] flex items-center justify-center mb-3">
              <svg className="w-6 h-6 text-[#627181]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <p className="text-[13px] font-medium text-[#8d9cac] mb-1">Document & Code Preview</p>
            <p className="text-[11px] text-[#627181] max-w-[240px] mb-4 leading-relaxed">
              Open markdown docs, reports, or code files to view them side-by-side with your agent chat.
            </p>
            {availableDocs.length > 0 && (
              <div className="w-full max-w-[280px] space-y-1 text-left">
                <div className="text-[10px] font-semibold text-[#627181] uppercase tracking-wider mb-1.5 px-1">
                  Project Documents
                </div>
                {availableDocs.slice(0, 4).map((doc) => (
                  <button
                    key={doc.path}
                    onClick={() => onOpenDoc(doc.path)}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[rgba(214,228,243,0.03)] hover:bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:text-[#eef3f8] text-[12px] transition-colors truncate"
                  >
                    <FileIcon path={doc.path} className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{doc.path}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {!loading && !error && activeTabPath && activeContent !== null && (
          <div>
            {isMarkdown ? (
              <div className="markdown-body prose prose-invert max-w-none text-[13px] leading-relaxed text-[#cbd5e0]">
                <Streamdown>
                  {activeContent}
                </Streamdown>
              </div>
            ) : (
              <pre className="font-mono text-[12px] leading-relaxed text-[#b3c0cd] whitespace-pre-wrap break-all select-text">
                <code>{activeContent}</code>
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
