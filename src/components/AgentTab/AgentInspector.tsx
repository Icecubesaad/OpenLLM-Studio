import { useEffect, useState, useMemo } from 'react';
import { GitStatusCard } from './GitStatusCard';
import { DiffViewer } from '../CodingWindow/DiffViewer';
import { readWorkspaceFile } from '../../lib/coding/tauri';
import type { InspectorView, PendingEdit } from '../../lib/coding/types';

export type { InspectorView };

interface AgentInspectorProps {
  view: InspectorView;
  workspaceRoot: string;
  pendingEdits: PendingEdit[];
  onViewChange?: (view: InspectorView) => void;
}

function viewTitle(view: InspectorView): string {
  switch (view.type) {
    case 'git':
      return 'Git';
    case 'file':
      return view.path;
    case 'diff':
      return `Diff: ${view.path}`;
    case 'command':
      return view.command;
    default:
      return 'Inspector';
  }
}

export function AgentInspector({ view, workspaceRoot, pendingEdits, onViewChange }: AgentInspectorProps) {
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
    return pendingEdits.find((e) => e.id === view.editId) || null;
  }, [view, pendingEdits]);

  const handleBackToGit = () => {
    onViewChange?.({ type: 'git' });
  };

  return (
    <div className="w-full h-full flex flex-col bg-[#1a1a18] text-[#faf9f5] border-l border-[rgba(250,249,245,0.06)]">
      {view.type !== 'git' && (
        <div className="flex items-center justify-between px-4 h-11 flex-shrink-0 border-b border-[rgba(250,249,245,0.06)]">
          <span className="text-[13px] font-medium truncate" title={viewTitle(view)}>
            {viewTitle(view)}
          </span>
          <button
            type="button"
            onClick={handleBackToGit}
            className="text-[11px] text-[#a09d96] hover:text-[#faf9f5] transition-colors"
          >
            Back to Git
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-hidden">
        {view.type === 'git' && <GitStatusCard workspaceRoot={workspaceRoot} />}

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
}
