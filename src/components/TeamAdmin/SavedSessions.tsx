import { useState, useEffect } from 'react';
import { listSavedSessions, restoreAgentSession, deleteSavedSession } from '../../lib/tauri';
import type { SavedAgentSession } from '../../lib/types';

export function SavedSessions({ workspaceRoot }: { workspaceRoot: string }) {
  const [sessions, setSessions] = useState<SavedAgentSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!workspaceRoot) return;
    setLoading(true);
    setError(null);
    try {
      const data = await listSavedSessions(workspaceRoot);
      setSessions(data || []);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [workspaceRoot]);

  const handleRestore = async (id: string) => {
    try {
      await restoreAgentSession(id);
      alert('Session restored. Reload the chat to continue.');
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this saved checkpoint?')) return;
    try {
      await deleteSavedSession(id);
      load();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
      <div>
        <h3 className="text-base font-medium text-[#eef3f8]">Saved Checkpoints</h3>
        <p className="text-xs text-[#627181] mt-1">Restore previous agent sessions, including workspace state.</p>
      </div>
      {error && <div className="bg-red-900/10 border border-red-800/30 rounded-xl p-3"><p className="text-xs text-red-400">{error}</p></div>}
      {loading && <p className="text-xs text-[#627181]">Loading...</p>}
      {!loading && sessions.length === 0 && <p className="text-xs text-[#627181]">No saved checkpoints for this workspace.</p>}
      <div className="space-y-2">
        {sessions.map((s) => (
          <div key={s.id} className="flex items-center justify-between bg-[#1c2733] rounded-lg p-3">
            <div>
              <p className="text-sm text-[#d6dfe9]">{s.title}</p>
              <p className="text-[11px] text-[#627181]">{s.model_name} · {s.messages.length} messages · {new Date(s.updated_at * 1000).toLocaleString()}</p>
              {s.checkpoint_ref && <p className="text-[10px] text-emerald-400 mt-0.5">Git checkpoint {s.checkpoint_ref.slice(0, 8)}</p>}
            </div>
            <div className="flex gap-2">
              <button onClick={() => handleRestore(s.id)} className="px-3 py-1.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors">Restore</button>
              <button onClick={() => handleDelete(s.id)} className="px-3 py-1.5 bg-red-900/20 hover:bg-red-900/30 text-red-400 border border-red-800/30 rounded-lg text-xs font-medium transition-colors">Delete</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
