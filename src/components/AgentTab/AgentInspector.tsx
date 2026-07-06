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
  onClose?: () => void;
}

function viewTitle(view: InspectorView): string {
  switch (view.type) {
    case 'git':
      return 'Git';
    case 'environment':
      return 'Environment';
    case 'review':
      return 'Review';
    case 'plan':
      return 'Plan';
    case 'sources':
      return 'Sources';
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
  function AgentInspector({ view: controlledView, defaultView, workspaceRoot, pendingEdits = [], branchName, onViewChange, onClose }, ref) {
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

  const isDetailView = view.type !== 'environment';

  return (
    <div className="w-full h-full flex flex-col bg-[#111110] text-[#faf9f5] pointer-events-auto">
      {/* Header bar */}
      <div className="flex items-center justify-between px-3 h-10 flex-shrink-0 border-b border-[rgba(250,249,245,0.05)]">
        {isDetailView ? (
          <>
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => handleViewChange({ type: 'environment' })}
                className="p-1 rounded-md text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
                title="Back"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </button>
              <span className="text-[12px] font-medium text-[#a09d96] truncate">{viewTitle(view)}</span>
            </div>
          </>
        ) : (
          <span className="text-[12px] font-medium text-[#a09d96]">Environment</span>
        )}
        <div className="flex items-center gap-1">
          {view.type === 'environment' && (
            <button
              type="button"
              className="p-1 rounded-md text-[#4a4844] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
              title="Add context"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-[#4a4844] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
              title="Close inspector"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                <path d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {view.type === 'environment' && (
          <EnvironmentPanel pendingEdits={pendingEdits} workspaceRoot={workspaceRoot} branchName={branchName} onViewChange={handleViewChange} />
        )}

        {view.type === 'review' && (
          <div className="h-full overflow-hidden">
            <ReviewPanel pendingEdits={pendingEdits} onViewChange={handleViewChange} />
          </div>
        )}

        {view.type === 'plan' && (
          <div className="h-full overflow-hidden">
            <PlanPanel workspaceRoot={workspaceRoot} />
          </div>
        )}

        {view.type === 'sources' && (
          <div className="h-full overflow-hidden">
            <SourcesPanel workspaceRoot={workspaceRoot} />
          </div>
        )}

        {view.type === 'git' && (
          <div className="h-full p-2">
            <GitStatusCard workspaceRoot={workspaceRoot} />
          </div>
        )}

        {view.type === 'file' && (
          <div className="w-full h-full overflow-auto bg-[#111110]">
            {fileLoading && (
              <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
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
          <div className="w-full h-full overflow-auto p-4 bg-[#111110]">
            {activeEdit ? (
              <DiffViewer oldText={activeEdit.original} newText={activeEdit.proposed} />
            ) : (
              <div className="text-[12px] text-[#4a4844]">
                No pending edit found for {view.path}.
              </div>
            )}
          </div>
        )}

        {view.type === 'command' && (
          <div className="w-full h-full overflow-auto bg-[#111110]">
            <div className="p-3 border-b border-[rgba(250,249,245,0.05)]">
              <span className="text-[10px] text-[#4a4844] uppercase tracking-[0.08em] font-semibold">Command</span>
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

/* ────────────────────────────────────────────────────────────
   Environment Panel — Codex-style right sidebar
   ──────────────────────────────────────────────────────────── */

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
      {/* Changes row — Codex-style with prominent stats */}
      <div className="p-2 space-y-0.5">
        <InspectorRow
          icon={<ChangesIcon />}
          label="Changes"
          stat={
            (totalAdded > 0 || totalRemoved > 0) ? (
              <span className="text-[11px] font-mono tabular-nums">
                <span className="text-[#7AC090]">+{totalAdded.toLocaleString()}</span>{' '}
                <span className="text-[#E07070]">-{totalRemoved.toLocaleString()}</span>
              </span>
            ) : null
          }
          onClick={() => onViewChange({ type: 'review' })}
        />
        <InspectorRow
          icon={<MonitorIcon />}
          label="Local"
          chevron
          muted
        />
        <InspectorRow
          icon={<BranchIcon />}
          label={branchName || 'main'}
          chevron
        />
        <InspectorRow
          icon={<CommitIcon />}
          label="Commit or push"
          onClick={() => onViewChange({ type: 'git' })}
        />
        {githubUrl && (
          <InspectorRow
            icon={<GlobeIcon />}
            label="GitHub CLI unavailable"
            muted
          />
        )}
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Plan section — Codex-inspired */}
      <div className="p-2">
        <SectionHeader label="Plan" />
        <InspectorRow
          icon={<PlanIcon />}
          label="View agent plan"
          onClick={() => onViewChange({ type: 'plan' })}
        />
      </div>

      <div className="mx-2 h-px bg-[rgba(250,249,245,0.04)] my-1" />

      {/* Sources section — Codex-inspired */}
      <div className="p-2">
        <SectionHeader label="Sources" />
        <InspectorRow
          icon={<SourcesIcon />}
          label="Context files"
          onClick={() => onViewChange({ type: 'sources' })}
        />
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Plan Panel — reads plan.md / task.md from workspace
   ──────────────────────────────────────────────────────────── */

function PlanPanel({ workspaceRoot }: { workspaceRoot: string }) {
  const [planContent, setPlanContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    // Try reading plan.md, then task.md, then .openllm/plan.md
    const candidates = ['plan.md', 'task.md', '.openllm/plan.md', 'PLAN.md', 'TODO.md'];
    
    (async () => {
      for (const file of candidates) {
        try {
          const content = await readWorkspaceFile(file, workspaceRoot);
          if (!cancelled && content) {
            setPlanContent(content);
            setLoading(false);
            return;
          }
        } catch {
          // try next
        }
      }
      if (!cancelled) {
        setPlanContent(null);
        setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [workspaceRoot]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
          Loading plan…
        </div>
      </div>
    );
  }

  if (!planContent) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <PlanIcon className="w-5 h-5 text-[#4a4844]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No plan found</p>
        <p className="text-[11px] text-[#4a4844] max-w-[200px]">
          Create a <span className="font-mono text-[#6c6a64]">plan.md</span> or <span className="font-mono text-[#6c6a64]">task.md</span> in your project root to track the agent's work.
        </p>
      </div>
    );
  }

  // Parse simple markdown checklist
  const lines = planContent.split('\n');
  return (
    <div className="h-full overflow-y-auto p-3 space-y-1">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1.5" />;

        // Headings
        if (trimmed.startsWith('# ')) {
          return <div key={i} className="text-[13px] font-semibold text-[#e8e4dc] mt-2 mb-1">{trimmed.slice(2)}</div>;
        }
        if (trimmed.startsWith('## ')) {
          return <div key={i} className="text-[12px] font-semibold text-[#a09d96] mt-2 mb-0.5">{trimmed.slice(3)}</div>;
        }

        // Checklist items
        const checkMatch = trimmed.match(/^- \[([ xX/])\] (.+)$/);
        if (checkMatch) {
          const checked = checkMatch[1].toLowerCase() === 'x';
          const inProgress = checkMatch[1] === '/';
          const text = checkMatch[2];
          return (
            <div key={i} className="flex items-start gap-2 py-0.5 group">
              <div className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 mt-0.5 border ${
                checked
                  ? 'bg-[#7AC090]/20 border-[#7AC090]/30'
                  : inProgress
                  ? 'bg-[#E0A85F]/15 border-[#E0A85F]/30'
                  : 'border-[rgba(250,249,245,0.12)] bg-[rgba(250,249,245,0.03)]'
              }`}>
                {checked && (
                  <svg className="w-2.5 h-2.5 text-[#7AC090]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                )}
                {inProgress && (
                  <div className="w-2 h-2 rounded-full bg-[#E0A85F] animate-pulse" />
                )}
              </div>
              <span className={`text-[12px] leading-[1.4] ${
                checked ? 'text-[#6c6a64] line-through' : inProgress ? 'text-[#E0A85F]' : 'text-[#a09d96]'
              }`}>
                {text}
              </span>
            </div>
          );
        }

        // Regular list items
        if (trimmed.startsWith('- ')) {
          return (
            <div key={i} className="flex items-start gap-2 py-0.5 pl-1">
              <span className="text-[#4a4844] text-[10px] mt-1">•</span>
              <span className="text-[12px] text-[#a09d96] leading-[1.4]">{trimmed.slice(2)}</span>
            </div>
          );
        }

        // Regular text
        return <div key={i} className="text-[12px] text-[#8a8a8a] leading-[1.4]">{trimmed}</div>;
      })}
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Sources Panel — shows context files the agent has accessed
   ──────────────────────────────────────────────────────────── */

function SourcesPanel({ workspaceRoot: _workspaceRoot }: { workspaceRoot: string }) {
  // In the future, this would read from the agent's context tracker.
  // For now, show a placeholder that explains what this panel will do.
  return (
    <div className="flex flex-col items-center justify-center h-full px-6 text-center">
      <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
        <SourcesIcon className="w-5 h-5 text-[#4a4844]" />
      </div>
      <p className="text-[13px] text-[#6c6a64] mb-1.5">Context sources</p>
      <p className="text-[11px] text-[#4a4844] max-w-[200px]">
        Files loaded into the agent's context will appear here during an active session.
      </p>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────
   Review Panel — shows pending edits / diffs
   ──────────────────────────────────────────────────────────── */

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
      {/* Stats header — Codex-style */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-[rgba(250,249,245,0.05)]">
        <div className="flex items-center gap-2 text-[11px] text-[#6c6a64]">
          <span>Last turn</span>
          <svg className="w-3 h-3 text-[#4a4844]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
        <span className="text-[11px] font-mono tabular-nums">
          <span className="text-[#7AC090]">+{totalAdded.toLocaleString()}</span>{' '}
          <span className="text-[#E07070]">-{totalRemoved.toLocaleString()}</span>
        </span>
      </div>

      {/* Action bar */}
      <div className="flex items-center gap-1 px-3 py-2 border-b border-[rgba(250,249,245,0.04)]">
        <span className="text-[10px] text-[#4a4844]">…</span>
        <div className="flex-1" />
        <button className="p-1 rounded text-[#4a4844] hover:text-[#a09d96] transition-colors" title="Undo all">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h10a5 5 0 015 5v2M3 10l4-4M3 10l4 4" />
          </svg>
        </button>
        <button className="p-1 rounded text-[#4a4844] hover:text-[#a09d96] transition-colors" title="Refresh">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>
        <button className="p-1 rounded text-[#4a4844] hover:text-[#a09d96] transition-colors" title="Settings">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <circle cx="12" cy="12" r="3" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4" />
          </svg>
        </button>
      </div>

      <div className="p-2 space-y-1">
        {pendingEdits.length === 0 && (
          <div className="text-center py-8 text-[12px] text-[#4a4844]">
            No pending changes to review
          </div>
        )}
        {pendingEdits.map((edit) => {
          const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
          const ext = fileName.split('.').pop() || '';
          const isExpanded = expandedIds.has(edit.id);
          return (
            <div key={edit.id} className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.02)] overflow-hidden">
              <button
                onClick={() => {
                  toggleExpanded(edit.id);
                  if (!isExpanded) onViewChange({ type: 'diff', editId: edit.id, path: edit.path });
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-[rgba(250,249,245,0.03)] transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-medium bg-[rgba(250,249,245,0.05)] text-[#6c6a64] uppercase">
                    {ext || 'file'}
                  </span>
                  <span className="text-[12px] text-[#e8e4dc] truncate" title={edit.path}>
                    {fileName}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-[10px] font-mono tabular-nums">
                    <span className="text-[#7AC090]">+{edit.addedLines}</span>{' '}
                    <span className="text-[#E07070]">-{edit.removedLines}</span>
                  </span>
                  <svg className={`w-3 h-3 text-[#4a4844] transition-transform duration-150 ${isExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </div>
              </button>
              {isExpanded && (
                <div className="h-48 border-t border-[rgba(250,249,245,0.05)]">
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

/* ────────────────────────────────────────────────────────────
   Shared sub-components
   ──────────────────────────────────────────────────────────── */

function SectionHeader({ label }: { label: string }) {
  return (
    <div className="px-1 py-1 text-[10px] font-semibold text-[#4a4844] uppercase tracking-[0.08em]">
      {label}
    </div>
  );
}

function InspectorRow({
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
      className={`w-full flex items-center justify-between gap-2 px-2 py-[6px] rounded-lg text-left transition-all duration-150 ${
        muted ? 'opacity-50 cursor-default' : 'hover:bg-[rgba(250,249,245,0.04)]'
      }`}
      disabled={muted}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-4 h-4 flex items-center justify-center text-[#6c6a64]">{icon}</span>
        <span className={`text-[12px] truncate ${muted ? 'text-[#4a4844]' : 'text-[#a09d96]'}`}>{label}</span>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        {stat}
        {chevron && (
          <svg className="w-3 h-3 text-[#4a4844]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
          </svg>
        )}
      </div>
    </button>
  );
}

function normalizeGitRemoteUrl(remote: string): string | null {
  if (!remote) return null;
  const sshMatch = remote.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshMatch) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  }
  if (remote.startsWith('https://github.com/')) {
    return remote.replace(/\.git$/, '');
  }
  return null;
}

/* ── Icons ─────────────────────────────────────────────── */

function ChangesIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
    </svg>
  );
}

function MonitorIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  );
}

function BranchIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
    </svg>
  );
}

function CommitIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <circle cx="12" cy="12" r="3" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v6m0 6v6" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" />
    </svg>
  );
}

function PlanIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
    </svg>
  );
}

function SourcesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
    </svg>
  );
}
