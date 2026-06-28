import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface SharedSession {
  id: string;
  title: string;
  owner_name: string;
  model_name: string;
  status: string;
  shared_at: string;
}

export function TeamSessions() {
  const [sessions, setSessions] = useState<SharedSession[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try { setSessions(await invoke<SharedSession[]>('list_shared_sessions')); }
      catch { /* empty */ } finally { setLoading(false); }
    })();
  }, []);

  const statusColor = (s: string) => {
    switch (s) {
      case 'waiting': return 'bg-amber-900/20 text-amber-400 border-amber-800/30';
      case 'in_progress': return 'bg-blue-900/20 text-blue-400 border-blue-800/30';
      case 'completed': return 'bg-emerald-900/20 text-emerald-400 border-emerald-800/30';
      default: return 'bg-gray-800/30 text-gray-400 border-gray-700/30';
    }
  };

  return (
    <>
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Shared Sessions</h2>
        <p className="text-sm text-[#a09d96] mt-1">Team members can share agent sessions for handoffs.</p>
      </div>

      {loading ? (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-8 text-center">
          <p className="text-sm text-[#6c6a64]">Loading...</p>
        </div>
      ) : sessions.length === 0 ? (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-8 text-center">
          <p className="text-sm text-[#6c6a64]">No shared sessions yet. Share one from the coding workspace.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {sessions.map(s => (
            <div key={s.id} className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-5 flex items-start justify-between gap-4 hover:bg-[rgba(250,249,245,0.03)] transition-colors">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <h3 className="text-sm font-medium text-[#e8e4dc] truncate">{s.title}</h3>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium border ${statusColor(s.status)}`}>{s.status.replace('_', ' ')}</span>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-[#6c6a64]">
                  <span>By {s.owner_name}</span>
                  {s.model_name && <><span>·</span><span>{s.model_name}</span></>}
                  <span>·</span><span>{s.shared_at.slice(0, 10)}</span>
                </div>
              </div>
              <button className="flex-shrink-0 px-3 py-1.5 text-xs font-medium text-white bg-[#C15F3C] hover:bg-[#A84E2F] rounded-lg transition-colors">Continue</button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
