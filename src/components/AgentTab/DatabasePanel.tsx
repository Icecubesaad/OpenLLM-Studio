import { useEffect, useState, useCallback } from 'react';
import { listAgentSessions, getAgentMessages } from '../../lib/coding/tauri';
import type { AgentSession, AgentMessageRow } from '../../lib/coding/tauri';

/**
 * Live inspector for the SQLite store. Lets the user see exactly what the
 * agentic tab has persisted (sessions + their messages) so they can confirm
 * data before/after a write. Reads are re-runnable via Refresh.
 */
export function DatabasePanel({
  workspaceRoot,
  activeSessionId,
}: {
  workspaceRoot: string;
  activeSessionId?: string | null;
}) {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [messages, setMessages] = useState<AgentMessageRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(activeSessionId ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadMessages = useCallback(async (id: string | null) => {
    if (!id) {
      setMessages([]);
      return;
    }
    const msgs = await getAgentMessages(id);
    setMessages(msgs);
  }, []);

  // Temp draft ids are never persisted — ignore them so selecting a fresh
  // composer doesn't pin the selection to an id the DB listing can't contain.
  const effectiveActiveId = activeSessionId && !activeSessionId.startsWith('temp-') ? activeSessionId : null;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await listAgentSessions(workspaceRoot);
      setSessions(s);
      // Prefer the live active session; fall back to the sticky selection,
      // then the first stored row. Re-resolve every refresh so a temp→real
      // promotion lands on the new row instead of sticking to a stale id.
      const id = effectiveActiveId ?? selectedId ?? s[0]?.id ?? null;
      setSelectedId(id);
      await loadMessages(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot, effectiveActiveId, selectedId, loadMessages]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (error) {
    return (
      <div className="p-3 text-[12px] text-coral-soft">
        DB read failed: {error}
        <button onClick={() => void refresh()} className="ml-2 underline">
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-3 py-2 border-b border-canvas-hairline">
        <span className="text-[12px] text-ink-muted">
          {sessions.length} session{sessions.length === 1 ? '' : 's'} stored
        </span>
        <button
          onClick={() => void refresh()}
          disabled={loading}
          className="px-2 py-1 rounded-md bg-canvas-hairline text-[11px] text-ink hover:bg-canvas-hairline-strong transition-colors"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <div className="flex flex-1 min-h-0">
        <ul className="w-1/2 overflow-y-auto border-r border-canvas-hairline">
          {sessions.length === 0 && (
            <li className="px-3 py-2 text-[12px] text-ink-faint">No sessions stored yet.</li>
          )}
          {sessions.map((s) => (
            <li key={s.id}>
              <button
                onClick={() => {
                  setSelectedId(s.id);
                  void loadMessages(s.id);
                }}
                className={`w-full text-left px-3 py-2 text-[12px] ${
                  selectedId === s.id ? 'bg-canvas-hairline' : 'hover:bg-canvas-hairline'
                }`}
              >
                <span className="block truncate text-ink-dim">{s.title}</span>
                <span className="block text-[10px] text-ink-faint">{s.model_name}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="w-1/2 overflow-y-auto p-2 space-y-2">
          {messages.length === 0 && (
            <p className="text-[11px] text-ink-faint">No messages for this session.</p>
          )}
          {messages.map((m) => (
            <div key={m.id} className="text-[11px]">
              <span className="text-ink-faint ">{m.role}</span>
              <p className="text-ink-dim whitespace-pre-wrap break-words">
                {m.content.length > 400 ? `${m.content.slice(0, 400)}…` : m.content}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
