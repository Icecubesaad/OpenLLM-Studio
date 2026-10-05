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
    <div className="flex flex-col h-full bg-[#141413]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C]" />
          <span className="text-[13px] font-semibold text-[#e8e4dc]">
            Pending Edits
          </span>
          <span className="text-[12px] text-[#a09d96] font-mono">({edits.length})</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onRejectAll}
            className="click-scale text-[12px] px-3 py-1.5 rounded-full text-[#c0bdb6] hover:text-[#e07070] hover:bg-[rgba(224,112,112,0.1)] transition-colors"
            title="Reject all pending edits"
          >
            Reject all
          </button>
          <button
            onClick={onAcceptAll}
            className="click-scale text-[12px] font-medium px-3 py-1.5 rounded-full bg-[#C15F3C]/15 text-[#f0c1b0] hover:bg-[#C15F3C]/25 border border-[#C15F3C]/30 transition-colors"
            title="Accept all pending edits"
          >
            Accept all
          </button>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {edits.map((edit) => {
          const isActive = edit.id === activeEditId;
          return (
            <div
              key={edit.id}
              className={`row-soft group flex items-start gap-2.5 px-3 py-2.5 my-0.5 cursor-pointer ${
                isActive ? 'ring-1 ring-inset ring-[#C15F3C]/30' : ''
              }`}
              data-active={isActive ? 'true' : undefined}
              onClick={() => onSelect(edit)}
            >
              <div className="flex-shrink-0 mt-0.5">
                <FileIcon name={fileName(edit.path)} size={14} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className={`text-[13px] truncate font-medium ${isActive ? 'text-[#faf9f5]' : 'text-[#e8e4dc]'}`}>
                    {fileName(edit.path)}
                  </span>
                </div>
                {edit.description && (
                  <div className="text-[12px] text-[#a09d96] truncate mt-0.5" title={edit.description}>
                    {edit.description}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() => onReject(edit.id)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#e07070] hover:bg-[rgba(224,112,112,0.1)] transition-colors"
                  title="Reject"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
                <button
                  onClick={() => onAccept(edit.id)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#D47A5A] hover:bg-[#C15F3C]/15 transition-colors"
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
