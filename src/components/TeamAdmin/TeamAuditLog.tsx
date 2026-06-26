import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface AuditEntry {
  event_type: string;
  user_id: string | null;
  details: string;
  timestamp: number;
}

const LABELS: Record<string, string> = {
  agent_session_created: 'Session Created',
  agent_message_sent: 'Message Sent',
  tool_call_executed: 'Tool Executed',
  file_accessed: 'File Accessed',
  mcp_server_started: 'MCP Started',
  model_loaded: 'Model Loaded',
};

const COLORS: Record<string, string> = {
  agent_session_created: 'bg-blue-900/20 text-blue-400 border-blue-800/30',
  agent_message_sent: 'bg-emerald-900/20 text-emerald-400 border-emerald-800/30',
  tool_call_executed: 'bg-purple-900/20 text-purple-400 border-purple-800/30',
  file_accessed: 'bg-amber-900/20 text-amber-400 border-amber-800/30',
};

export function TeamAuditLog() {
  const [events, setEvents] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    try {
      const data = await invoke<AuditEntry[]>('query_audit_events', {
        filter: { eventType: typeFilter || null, userId: null, fromTimestamp: null, toTimestamp: null, limit: 200, offset: null },
      });
      setEvents(data ?? []);
    } catch {
      setEvents([]);
    } finally {
      setLoading(false);
    }
  }, [typeFilter]);

  useEffect(() => { fetchEvents(); }, [fetchEvents]);

  const filtered = events.filter(e => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (e.user_id ?? '').toLowerCase().includes(q) || e.event_type.toLowerCase().includes(q) || e.details.toLowerCase().includes(q);
  });

  const types = [...new Set(events.map(e => e.event_type))];

  return (
    <>
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Audit Log</h2>
        <p className="text-sm text-[#a09d96] mt-1">Immutable record of all agent actions across the team.</p>
      </div>

      <div className="flex gap-3">
        <div className="flex-1">
          <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by user, event, or details..."
            className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors" />
        </div>
        <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)}
          className="px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors appearance-none cursor-pointer">
          <option value="">All Types</option>
          {types.map(t => <option key={t} value={t}>{LABELS[t] ?? t}</option>)}
        </select>
        <button onClick={fetchEvents} className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
          Refresh
        </button>
      </div>

      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">Loading...</p></div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">No audit events found.</p></div>
        ) : (
          <div className="divide-y divide-[rgba(250,249,245,0.05)]">
            {filtered.map((e, i) => {
              const time = new Date(e.timestamp * 1000);
              const color = COLORS[e.event_type] ?? 'bg-gray-800/30 text-gray-400 border-gray-700/30';
              const label = LABELS[e.event_type] ?? e.event_type.replace(/_/g, ' ');
              let detail: string;
              try { const p = JSON.parse(e.details); detail = Object.entries(p).map(([k, v]) => `${k}: ${v}`).join(', '); }
              catch { detail = e.details; }
              return (
                <div key={i} className="px-5 py-3 hover:bg-[rgba(250,249,245,0.03)] transition-colors">
                  <div className="flex items-start gap-3">
                    <span className={`flex-shrink-0 text-[10px] px-2 py-0.5 rounded-full font-medium border ${color}`}>{label}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        {e.user_id && <span className="text-[#a09d96] font-medium">{e.user_id}</span>}
                        <span className="text-[#6c6a64]">·</span>
                        <span className="text-[#6c6a64] font-mono text-[10px]">{time.toLocaleString()}</span>
                      </div>
                      <p className="text-[11px] text-[#a09d96] mt-0.5 truncate">{detail}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-[11px] text-[#6c6a64] text-center">This log is immutable and append-only.</p>
    </>
  );
}
