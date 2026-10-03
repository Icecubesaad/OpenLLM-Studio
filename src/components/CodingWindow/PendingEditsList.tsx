import type { PendingEdit } from '../../lib/coding/types';
import { FileIcon } from '../../lib/coding/fileIcons';

interface PendingEditsListProps {
  edits: PendingEdit[];
  activeEditId: string | null;
  onSelect: (edit: PendingEdit) => void;
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
}

export function PendingEditsList({
  edits,
  activeEditId,
  onSelect,
  onAccept,
  onReject,
  onAcceptAll,
  onRejectAll,
}: PendingEditsListProps) {
  if (edits.length === 0) return null;

  const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

  return (
    <div className="flex flex-col h-full bg-[#070b10] border-r border-[rgba(214,228,243,0.06)]">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-[rgba(214,228,243,0.06)]">
        <div className="flex items-center gap-2">
          <span className="w-1 h-1 rounded-full bg-[#f7a41d]" />
          <span className="text-[10px] font-semibold text-[#8d9cac] tracking-[0.15em] uppercase">
            Pending Edits
          </span>
          <span className="text-[10px] text-[#627181] font-mono">({edits.length})</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onRejectAll}
            className="click-scale text-[10px] px-2 py-1 rounded text-[#a5b3c1] hover:text-[#E07070] hover:bg-[#2A1F1F] transition-colors"
            title="Reject all pending edits"
          >
            Reject all
          </button>
          <button
            onClick={onAcceptAll}
            className="click-scale text-[10px] px-2 py-1 rounded bg-[#f7a41d]/15 text-[#f7a41d] hover:bg-[#f7a41d]/25 hover:text-[#D47652] border border-[#f7a41d]/30 transition-colors"
            title="Accept all pending edits"
          >
            Accept all
          </button>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto py-1.5">
        {edits.map((edit) => {
          const isActive = edit.id === activeEditId;
          return (
            <div
              key={edit.id}
              className={`group flex items-start gap-2 px-3 py-2 mx-1.5 my-0.5 rounded-md cursor-pointer transition-colors ${
                isActive
                  ? 'bg-[#f7a41d]/12 ring-1 ring-inset ring-[#f7a41d]/30'
                  : 'hover:bg-[#101820]'
              }`}
              onClick={() => onSelect(edit)}
            >
              <div className="flex-shrink-0 mt-0.5">
                <FileIcon name={fileName(edit.path)} size={14} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className={`text-[12px] truncate font-medium ${isActive ? 'text-[#eef3f8]' : 'text-[#D4D4D4]'}`}>
                    {fileName(edit.path)}
                  </span>
                </div>
                {edit.description && (
                  <div className="text-[10px] text-[#777777] truncate mt-0.5" title={edit.description}>
                    {edit.description}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() => onReject(edit.id)}
                  className="p-1 rounded text-[#888888] hover:text-[#E07070] hover:bg-[#2A1F1F] transition-colors"
                  title="Reject"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
                <button
                  onClick={() => onAccept(edit.id)}
                  className="p-1 rounded text-[#888888] hover:text-[#f7a41d] hover:bg-[#f7a41d]/15 transition-colors"
                  title="Accept"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
