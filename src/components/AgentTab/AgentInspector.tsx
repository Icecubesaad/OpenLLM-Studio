import { useEffect, useState, useMemo, useImperativeHandle, forwardRef } from 'react';
import { GitStatusCard } from './GitStatusCard';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { readWorkspaceFile, runGitCommand } from '../../lib/coding/tauri';
import { useAppStore } from '../../store/appStore';
import type { InspectorView, PendingEdit } from '../../lib/coding/types';

export type { InspectorView };

export interface AgentInspectorHandle {
  openView: (view: InspectorView) => void;
}

interface AgentInspectorProps {
  view?: InspectorView;
  defaultView?: InspectorView;
  workspaceRoot: string;
  pendingEdits?: PendingEdit[];
  branchName?: string;
  onViewChange?: (view: InspectorView) => void;
}

function viewTitle(view: InspectorView): string {
  switch (view.type) {
    case 'git':
      return 'Git';
    case 'environment':
      return 'Environment';
    case 'review':
      return 'Review';
    case 'file':
      return view.path;
    case 'diff':
      return `Diff: ${view.path}`;
    case 'command':
      return 'Command';
    default:
      return 'Inspector';
  }
}

export const AgentInspector = forwardRef<AgentInspectorHandle, AgentInspectorProps>(
  function AgentInspector({ view: controlledView, defaultView, workspaceRoot, pendingEdits = [], branchName, onViewChange }, ref) {
  const [internalView, setInternalView] = useState<InspectorView>(defaultView ?? { type: 'environment' });
  const view = controlledView ?? internalView;

  useImperativeHandle(ref, () => ({
    openView: (next: InspectorView) => {
      setInternalView(next);
      onViewChange?.(next);
    },
  }));

  const handleViewChange = (next: InspectorView) => {
    setInternalView(next);
    onViewChange?.(next);
  };

  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);

  useEffect(() => {
    if (view.type !== 'file') {
      setFileContent(null);
      setFileError(null);
      setFileLoading(false);
      return;
    }

    if ('content' in view && view.content !== undefined) {
      setFileContent(view.content);
      setFileError(null);
      setFileLoading(false);
      return;
    }

    let cancelled = false;
    setFileLoading(true);
    setFileError(null);
    setFileContent(null);

    readWorkspaceFile(view.path, workspaceRoot)
      .then((content) => {
        if (cancelled) return;
        setFileContent(content);
      })
      .catch((err) => {
        if (cancelled) return;
        setFileError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (cancelled) return;
        setFileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [view, workspaceRoot]);

  const activeEdit = useMemo(() => {
    if (view.type !== 'diff') return null;
    if ('oldText' in view && 'newText' in view) {
      return {
        id: `diff-${Date.now()}`,
        path: view.path,
        original: view.oldText,
        proposed: view.newText,
        description: 'Diff view',
        kind: 'edit' as const,
        addedLines: 0,
        removedLines: 0,
        status: 'pending' as const,
        editCount: 1,
      };
    }
    return pendingEdits.find((e) => e.id === view.editId) || null;
  }, [view, pendingEdits]);

  const handleBackToEnvironment = () => {
    handleViewChange({ type: 'environment' });
  };

  return (
    <div className="w-full h-full flex flex-col bg-[#141413] text-[#faf9f5] pointer-events-auto">
      {view.type !== 'environment' && (
        <div className="flex items-center justify-between px-4 h-11 flex-shrink-0 border-b border-[rgba(250,249,245,0.06)]">
          <span className="text-[13px] font-medium truncate" title={viewTitle(view)}>
            {viewTitle(view)}
          </span>
          <button
            type="button"
            onClick={handleBackToEnvironment}
            className="text-[11px] text-[#a09d96] hover:text-[#faf9f5] transition-colors"
          >
            Back
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-hidden">
        {view.type === 'environment' && (
          <div className="h-full p-2">
            <div className="h-full bg-[#1a1a18] rounded-xl overflow-hidden">
              <EnvironmentPanel pendingEdits={pendingEdits} workspaceRoot={workspaceRoot} branchName={branchName} onViewChange={handleViewChange} />
            </div>
          </div>
        )}

        {view.type === 'review' && (
          <div className="h-full p-2">
            <div className="h-full bg-[#1a1a18] rounded-xl overflow-hidden">
              <ReviewPanel pendingEdits={pendingEdits} onViewChange={handleViewChange} />
            </div>
          </div>
        )}

        {view.type === 'git' && (
          <div className="h-full p-2">
            <GitStatusCard workspaceRoot={workspaceRoot} />
          </div>
        )}

        {view.type === 'file' && (
          <div className="w-full h-full overflow-auto bg-[#141413]">
            {fileLoading && (
              <div className="flex items-center justify-center h-full text-[12px] text-[#6c6a64]">
                Loading…
              </div>
            )}
            {fileError && (
              <div className="p-4 text-[12px] text-[#E07070]">
                Failed to read file: {fileError}
              </div>
            )}
            {!fileLoading && !fileError && fileContent !== null && (
              <pre className="p-3 text-[12px] font-mono whitespace-pre text-[#B1ADA1]">
                <code>{fileContent}</code>
              </pre>
            )}
          </div>
        )}

        {view.type === 'diff' && (
          <div className="w-full h-full overflow-auto p-4 bg-[#141413]">
            {activeEdit ? (
              <DiffViewer oldText={activeEdit.original} newText={activeEdit.proposed} />
            ) : (
              <div className="text-[12px] text-[#6c6a64]">
                No pending edit found for {view.path}.
              </div>
            )}
          </div>
        )}

        {view.type === 'command' && (
          <div className="w-full h-full overflow-auto bg-[#141413]">
            <div className="p-3 border-b border-[rgba(250,249,245,0.06)]">
              <span className="text-[11px] text-[#6c6a64] uppercase tracking-wider">Command</span>
              <pre className="mt-1 text-[12px] font-mono whitespace-pre-wrap break-all text-[#e8e4dc]">
                {view.command}
              </pre>
            </div>
            <pre className="p-3 text-[12px] font-mono whitespace-pre-wrap break-all text-[#B1ADA1]">
              {view.output}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
});

function EnvironmentPanel({
  pendingEdits,
  workspaceRoot,
  branchName,
  onViewChange,
}: {
  pendingEdits: PendingEdit[];
  workspaceRoot: string;
  branchName?: string;
  onViewChange: (view: InspectorView) => void;
}) {
  const addToast = useAppStore((s) => s.addToast);
  const [githubUrl, setGithubUrl] = useState<string | null>(null);
  const totalAdded = pendingEdits.reduce((sum, e) => sum + e.addedLines, 0);
  const totalRemoved = pendingEdits.reduce((sum, e) => sum + e.removedLines, 0);

  useEffect(() => {
    let cancelled = false;
    runGitCommand(workspaceRoot, ['remote', 'get-url', 'origin'])
      .then((url) => {
        if (cancelled) return;
        const normalized = normalizeGitRemoteUrl(url.trim());
        setGithubUrl(normalized);
      })
      .catch(() => {
        if (cancelled) return;
        setGithubUrl(null);
      });
    return () => { cancelled = true; };
  }, [workspaceRoot]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="flex items-center px-4 h-11 border-b border-[rgba(250,249,245,0.06)]">
        <span className="text-[13px] font-medium text-[#faf9f5]">Environment</span>
      </div>

      <div className="p-2 space-y-1">
        <EnvironmentRow
          icon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z" />
            </svg>
          }
          label="Changes"
          stat={<span className="text-[12px] font-mono"><span className="text-[#7AC090]">+{totalAdded}</span> <span className="text-[#E07070]">-{totalRemoved}</span></span>}
          onClick={() => onViewChange({ type: 'review' })}
        />
        <EnvironmentRow
          icon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
          }
          label="Local"
          chevron
        />
        <EnvironmentRow
          icon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
            </svg>
          }
          label={branchName || 'main'}
          chevron
        />
        <EnvironmentRow
          icon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <circle cx="12" cy="12" r="3" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06a1.65 1.65 0 00.33-1.82V9a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z" />
            </svg>
          }
          label="Commit or push"
        />
        {githubUrl && (
          <EnvironmentRow
            icon={
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <circle cx="12" cy="12" r="10" />
                <line x1="2" y1="12" x2="22" y2="12" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" />
              </svg>
            }
            label="Open on GitHub"
            onClick={() => {
              try {
                window.open(githubUrl, '_blank', 'noopener,noreferrer');
              } catch {
                addToast('Could not open GitHub', 'error');
              }
            }}
          />
        )}
      </div>

    </div>
  );
}

function EnvironmentRow({
  icon,
  label,
  stat,
  chevron,
  muted,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  stat?: React.ReactNode;
  chevron?: boolean;
  muted?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
        muted ? 'opacity-60 cursor-default' : 'hover:bg-[rgba(250,249,245,0.05)]'
      }`}
      disabled={muted}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-4 h-4 flex items-center justify-center text-[#8a8a8a]">{icon}</span>
        <span className={`text-[12px] truncate ${muted ? 'text-[#6c6a64]' : 'text-[#a09d96]'}`}>{label}</span>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        {stat}
        {chevron && (
          <svg className="w-3.5 h-3.5 text-[#8a8a8a]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        )}
      </div>
    </button>
  );
}

function normalizeGitRemoteUrl(remote: string): string | null {
  if (!remote) return null;
  // git@github.com:owner/repo.git -> https://github.com/owner/repo
  const sshMatch = remote.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshMatch) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  }
  // https://github.com/owner/repo.git -> https://github.com/owner/repo
  if (remote.startsWith('https://github.com/')) {
    return remote.replace(/\.git$/, '');
  }
  return null;
}

function ReviewPanel({
  pendingEdits,
  onViewChange,
}: {
  pendingEdits: PendingEdit[];
  onViewChange: (view: InspectorView) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const totalAdded = pendingEdits.reduce((sum, e) => sum + e.addedLines, 0);
  const totalRemoved = pendingEdits.reduce((sum, e) => sum + e.removedLines, 0);

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="flex items-center px-4 h-11 border-b border-[rgba(250,249,245,0.06)]">
        <span className="text-[13px] font-medium text-[#faf9f5]">Review</span>
      </div>

      <div className="flex items-center justify-between px-4 py-2 border-b border-[rgba(250,249,245,0.06)]">
        <div className="flex items-center gap-2 text-[12px] text-[#a09d96]">
          <span>Last turn</span>
          <svg className="w-3 h-3 text-[#8a8a8a]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
        <span className="text-[12px] font-mono">
          <span className="text-[#7AC090]">+{totalAdded}</span> <span className="text-[#E07070]">-{totalRemoved}</span>
        </span>
      </div>

      <div className="p-2 space-y-2">
        {pendingEdits.length === 0 && (
          <div className="text-center py-8 text-[12px] text-[#6c6a64]">
            No pending changes to review
          </div>
        )}
        {pendingEdits.map((edit) => {
          const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
          const ext = fileName.split('.').pop() || '';
          const isExpanded = expandedIds.has(edit.id);
          return (
            <div key={edit.id} className="rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#1a1a18] overflow-hidden">
              <button
                onClick={() => {
                  toggleExpanded(edit.id);
                  if (!isExpanded) onViewChange({ type: 'diff', editId: edit.id, path: edit.path });
                }}
                className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-[rgba(250,249,245,0.03)] transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#252320] text-[#a09d96] uppercase">
                    {ext || 'file'}
                  </span>
                  <span className="text-[12px] text-[#faf9f5] truncate" title={edit.path}>
                    {fileName}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-[11px] font-mono">
                    <span className="text-[#7AC090]">+{edit.addedLines}</span>{' '}
                    <span className="text-[#E07070]">-{edit.removedLines}</span>
                  </span>
                  <svg className={`w-3.5 h-3.5 text-[#8a8a8a] transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </div>
              </button>
              {isExpanded && (
                <div className="h-48 border-t border-[rgba(250,249,245,0.06)]">
                  <DiffViewer oldText={edit.original} newText={edit.proposed} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
