import { useState, useRef, useEffect } from 'react';
import type { ChatSession } from '../../lib/coding/types';

interface ChatSessionTabsProps {
  sessions: ChatSession[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
}

export function ChatSessionTabs({
  sessions,
  activeSessionId,
  onSelectSession,
  onCreateSession,
  onDeleteSession,
  onRenameSession,
}: ChatSessionTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const tabsContainerRef = useRef<HTMLDivElement>(null);

  // Focus input when editing starts
  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  // Close context menu on click outside
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [contextMenu]);

  const handleRenameSubmit = (id: string) => {
    if (editTitle.trim()) {
      onRenameSession(id, editTitle.trim());
    }
    setEditingId(null);
  };

  const handleContextMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    setContextMenu({ id, x: e.clientX, y: e.clientY });
  };

  return (
    <div data-testid="agent-session-tabs" className="flex items-center h-9 bg-[#0B0B0B] border-b border-[#242424] px-1.5 relative">
      {/* Scrollable tabs */}
      <div
        ref={tabsContainerRef}
        className="flex items-center gap-0.5 overflow-x-auto scrollbar-none flex-1"
      >
        {sessions.map((session) => {
          const isActive = session.id === activeSessionId;
          const isEditing = session.id === editingId;

          return (
            <div
              key={session.id}
              className={`group flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-t cursor-pointer transition-all flex-shrink-0 max-w-[160px] ${
                isActive
                  ? 'bg-[#181818] text-[#F2F2F2] border border-[#333]'
                  : 'text-[#888] hover:text-[#D4D4D4] hover:bg-[#151515]'
              }`}
              onClick={() => onSelectSession(session.id)}
              onContextMenu={(e) => handleContextMenu(e, session.id)}
              onDoubleClick={() => {
                setEditingId(session.id);
                setEditTitle(session.title);
              }}
            >
              {/* Chat icon */}
              <svg className="w-3 h-3 text-[#C15F3C] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>

              {isEditing ? (
                <input
                  ref={editInputRef}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  onBlur={() => handleRenameSubmit(session.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleRenameSubmit(session.id);
                    if (e.key === 'Escape') setEditingId(null);
                  }}
                  className="bg-transparent border-b border-[#C15F3C] text-[11px] text-white outline-none w-full min-w-[40px]"
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span className="truncate">{session.title}</span>
              )}

              {/* Close button */}
              {sessions.length > 1 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteSession(session.id);
                  }}
                  className="ml-0.5 opacity-0 group-hover:opacity-100 hover:text-[#E07070] transition-all flex-shrink-0"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* New session button */}
      <button
        onClick={onCreateSession}
        className="p-1 text-[#888] hover:text-white hover:bg-[#2A2A2A] rounded transition-all ml-0.5 flex-shrink-0"
        title="New Chat (Ctrl+Shift+N)"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
        </svg>
      </button>

      {/* Context menu */}
      {contextMenu && (
        <div
          className="fixed z-50 bg-[#1C1C1C] border border-[#333] rounded-lg shadow-xl py-1 min-w-[140px]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            className="w-full text-left px-3 py-1.5 text-xs text-[#D4D4D4] hover:bg-[#2A2A2A] transition-colors"
            onClick={() => {
              const session = sessions.find((s) => s.id === contextMenu.id);
              if (session) {
                setEditingId(session.id);
                setEditTitle(session.title);
              }
              setContextMenu(null);
            }}
          >
            Rename
          </button>
          {sessions.length > 1 && (
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#E07070] hover:bg-[#3A2020] transition-colors"
              onClick={() => {
                onDeleteSession(contextMenu.id);
                setContextMenu(null);
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
}
