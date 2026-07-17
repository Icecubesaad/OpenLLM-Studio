import { useState, useRef, useEffect } from 'react';
import type { ChatSession } from '../../lib/coding/types';

interface ChatSessionTabsProps {
  sessions: ChatSession[];
  visibleTabIds: string[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onCloseTab: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onPinSession: (id: string, pinned: boolean) => void;
  /** Whether the agent is currently streaming on the active session. */
  isStreaming?: boolean;
  /** Set of session ids that are streaming in the background. */
  streamingSessionIds?: Set<string>;
}

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function ChatSessionTabs({
  sessions,
  visibleTabIds,
  activeSessionId,
  onSelectSession,
  onCreateSession,
  onCloseTab,
  onDeleteSession,
  onRenameSession,
  onPinSession,
  isStreaming = false,
  streamingSessionIds,
}: ChatSessionTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [showAllDropdown, setShowAllDropdown] = useState(false);
  const editInputRef = useRef<HTMLInputElement>(null);
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Focus input when editing starts
  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  // Close context menu & dropdown on click outside
  useEffect(() => {
    if (!contextMenu && !showAllDropdown) return;
    const close = (e: MouseEvent) => {
      if (showAllDropdown && dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowAllDropdown(false);
      }
      if (contextMenu) setContextMenu(null);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [contextMenu, showAllDropdown]);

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
    <div data-testid="agent-session-tabs" className="flex items-center h-9 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.07)] px-1.5 relative">
      {/* Scrollable tabs */}
      <div
        ref={tabsContainerRef}
        className="flex items-center overflow-x-auto scrollbar-none flex-1 h-full"
      >
        {sessions
          .filter(s => visibleTabIds.includes(s.id))
          .sort((a, b) => {
            // Pinned sessions float to the front.
            if ((b.pinned ? 1 : 0) !== (a.pinned ? 1 : 0)) {
              return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
            }
            return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          })
          .map((session) => {
          const isActive = session.id === activeSessionId;
          const isEditing = session.id === editingId;
          const isBackgroundStreaming =
            !!streamingSessionIds?.has(session.id) && !isActive;

          return (
            <div
              key={session.id}
              className={`group flex items-center gap-2 px-4 py-2 text-[12px] font-medium cursor-pointer transition-colors relative border-r border-[rgba(250,249,245,0.07)] min-w-[120px] max-w-[200px] h-full ${
                isActive
                  ? 'bg-[#1f1e1b] text-[#E0E0E0] border-t-2 border-t-[#C15F3C]'
                  : 'bg-[#1a1a18] text-[#a09d96] hover:bg-[#151515] hover:text-[#e8e4dc] border-t-2 border-t-transparent'
              }`}
              onClick={() => onSelectSession(session.id)}
              onContextMenu={(e) => handleContextMenu(e, session.id)}
              onDoubleClick={() => {
                setEditingId(session.id);
                setEditTitle(session.title);
              }}
              title={isActive ? "Double-click to rename" : ""}
            >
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
                <>
                  {/* Running indicator */}
                  {(isActive ? isStreaming : isBackgroundStreaming) && (
                    <span className="relative inline-flex h-2 w-2 flex-shrink-0" title="Agent is running">
                      <span className="absolute inline-flex h-full w-full rounded-full bg-[#C15F3C] opacity-40 animate-ping"></span>
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-[#C15F3C]"></span>
                    </span>
                  )}
                  {/* Pin indicator */}
                  {session.pinned && (
                    <svg className="w-2.5 h-2.5 text-[#C15F3C] flex-shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-label="Pinned">
                      <path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/>
                    </svg>
                  )}
                  <span className="truncate flex-1">{session.title}</span>
                </>
              )}

              {/* Pin toggle */}
              {!isEditing && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onPinSession(session.id, !session.pinned);
                  }}
                  className={`flex-shrink-0 p-0.5 rounded transition-all ${
                    session.pinned
                      ? 'text-[#C15F3C] opacity-100'
                      : 'text-[#888] opacity-0 group-hover:opacity-100 hover:text-[#C15F3C]'
                  }`}
                  title={session.pinned ? 'Unpin tab' : 'Pin tab'}
                >
                  <svg className="w-3 h-3" fill={session.pinned ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
                  </svg>
                </button>
              )}

              {/* Close tab button */}
              <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(session.id);
                  }}
                  className="ml-0.5 opacity-0 group-hover:opacity-100 hover:text-[#E07070] transition-all flex-shrink-0"
                  title="Close tab"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
            </div>
          );
        })}
      </div>

      {/* All chats dropdown */}
      <div className="relative flex-shrink-0" ref={dropdownRef}>
        <button
          onClick={(e) => { e.stopPropagation(); setShowAllDropdown((v) => !v); }}
          className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium text-[#a09d96] hover:text-[#E0E0E0] hover:bg-[#252320] rounded transition-all ml-1 border border-transparent hover:border-[rgba(250,249,245,0.10)]"
          title="Recent Project Chats"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Recent
        </button>

        {showAllDropdown && (
          <div className="absolute right-0 top-full mt-1 z-50 bg-[#151515] border border-[rgba(250,249,245,0.10)] rounded-lg shadow-xl py-1 min-w-[260px] max-h-[360px] overflow-y-auto">
            <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider text-[#6c6a64] font-medium border-b border-[rgba(250,249,245,0.07)]">
              {sessions.length} chat{sessions.length !== 1 ? 's' : ''}
            </div>
            {sessions
              .filter((session) => !session.id.startsWith('temp-') && session.messages.length > 0)
              .sort((a, b) => new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime())
              .map((session) => {
              const isActive = session.id === activeSessionId;
              return (
                <div
                  key={session.id}
                  className={`flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors ${
                    isActive ? 'bg-[#2A2A2A]' : 'hover:bg-[#1F1F1F]'
                  }`}
                  onClick={() => {
                    onSelectSession(session.id);
                    setShowAllDropdown(false);
                  }}
                >
                  <div className="flex-1 min-w-0">
                    <div className={`text-[12px] truncate ${isActive ? 'text-[#E0E0E0] font-medium' : 'text-[#B1ADA1]'}`}>
                      {session.title}
                    </div>
                    <div className="text-[10px] text-[#6c6a64]">
                      {formatRelativeTime(session.lastActiveAt)}
                    </div>
                  </div>
                  {isActive && (
                    <svg className="w-3 h-3 text-[#C15F3C] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                  {sessions.length > 1 && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSession(session.id);
                        if (activeSessionId === session.id) setShowAllDropdown(false);
                      }}
                      className="p-0.5 text-[#6c6a64] hover:text-[#E07070] transition-colors flex-shrink-0"
                      title="Delete session"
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
        )}
      </div>

      {/* New session button */}
      <button
        data-testid="agent-new-session-btn"
        onClick={onCreateSession}
        className="p-1.5 text-[#a09d96] hover:text-white hover:bg-[#252320] rounded transition-all ml-1 flex-shrink-0"
        title="New Chat (Ctrl+Shift+N)"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
        </svg>
      </button>

      {/* Context menu */}
      {contextMenu && (
        <div
          className="fixed z-50 bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] rounded-lg shadow-xl py-1 min-w-[140px]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            className="w-full text-left px-3 py-1.5 text-xs text-[#e8e4dc] hover:bg-[#252320] transition-colors"
            onClick={() => {
              const session = sessions.find((s) => s.id === contextMenu.id);
              if (session) onPinSession(session.id, !session.pinned);
              setContextMenu(null);
            }}
          >
            {sessions.find((s) => s.id === contextMenu.id)?.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            className="w-full text-left px-3 py-1.5 text-xs text-[#e8e4dc] hover:bg-[#252320] transition-colors"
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
