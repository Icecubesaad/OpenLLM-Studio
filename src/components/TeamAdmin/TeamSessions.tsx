import { useState, useEffect } from 'react';
import {
  listSharedSessions,
  shareAgentSessionFull,
  getSharedSessionContext,
  continueSharedSession,
  updateSharedSessionPermission,
  deleteSharedSession,
  type SharedSessionEntry,
  type SharedSessionContext,
} from '../../lib/tauri';

export function TeamSessions() {
  const [sessions, setSessions] = useState<SharedSessionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [showShare, setShowShare] = useState(false);
  const [shareSessionId, setShareSessionId] = useState('');
  const [shareTitle, setShareTitle] = useState('');
  const [sharePermission, setSharePermission] = useState('view');
  const [details, setDetails] = useState<SharedSessionContext | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      setSessions(await listSharedSessions());
    } catch { /* empty */ } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const statusColor = (s: string) => {
    switch (s) {
      case 'waiting': return 'bg-amber-900/20 text-amber-400 border-amber-800/30';
      case 'in_progress': return 'bg-blue-900/20 text-blue-400 border-blue-800/30';
      case 'completed': return 'bg-emerald-900/20 text-emerald-400 border-emerald-800/30';
      default: return 'bg-gray-800/30 text-gray-400 border-gray-700/30';
    }
  };

  const permissionColor = (p: string) => {
    switch (p) {
      case 'edit': return 'bg-purple-900/20 text-purple-400 border-purple-800/30';
      case 'continue': return 'bg-blue-900/20 text-blue-400 border-blue-800/30';
      default: return 'bg-gray-800/30 text-gray-400 border-gray-700/30';
    }
  };

  const handleShare = async () => {
    if (!shareSessionId.trim() || !shareTitle.trim()) return;
    try {
      await shareAgentSessionFull(shareSessionId.trim(), shareTitle.trim(), sharePermission);
      setShareSessionId('');
      setShareTitle('');
      setSharePermission('view');
      setShowShare(false);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleContinue = async (shareId: string, permission: string) => {
    if (permission === 'view') {
      alert('This session is view-only and cannot be continued.');
      return;
    }
    try {
      await continueSharedSession(shareId);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleViewDetails = async (shareId: string) => {
    try {
      setDetails(await getSharedSessionContext(shareId));
    } catch (e) { console.error(e); }
  };

  const handleChangePermission = async (shareId: string, permission: string) => {
    try {
      await updateSharedSessionPermission(shareId, permission);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleDelete = async (shareId: string) => {
    if (!confirm('Delete this shared session?')) return;
    try {
      await deleteSharedSession(shareId);
      await load();
    } catch (e) { console.error(e); }
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Shared Sessions</h2>
          <p className="text-sm text-[#a09d96] mt-1">Team members can share agent sessions for handoffs.</p>
        </div>
        <button onClick={() => setShowShare(true)} className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
          Share Session
        </button>
      </div>

      {showShare && (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input type="text" value={shareSessionId} onChange={e => setShareSessionId(e.target.value)}
              placeholder="Session ID"
              className="md:col-span-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors font-mono" />
            <input type="text" value={shareTitle} onChange={e => setShareTitle(e.target.value)}
              placeholder="Share title"
              className="md:col-span-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors" />
            <select value={sharePermission} onChange={e => setSharePermission(e.target.value)}
              className="px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors">
              <option value="view">View only</option>
              <option value="continue">Continue</option>
              <option value="edit">Edit</option>
            </select>
          </div>
          <div className="flex gap-2">
            <button onClick={handleShare} disabled={!shareSessionId.trim() || !shareTitle.trim()}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Share</button>
            <button onClick={() => { setShowShare(false); setShareSessionId(''); setShareTitle(''); setSharePermission('view'); }}
              className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      {details && (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-medium text-[#faf9f5]">Session Details</h3>
            <button onClick={() => setDetails(null)} className="text-[11px] text-[#6c6a64] hover:text-[#a09d96]">Close</button>
          </div>
          <p className="text-xs text-[#a09d96]">{details.title} · {details.permission} · {details.messages.length} messages · {details.toolCalls.length} tool calls</p>
          <p className="text-[11px] text-[#6c6a64] font-mono">{details.id}</p>
        </div>
      )}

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
                  <span>By {s.ownerName}</span>
                  {s.modelName && <><span>·</span><span>{s.modelName}</span></>}
                  <span>·</span><span>{s.sharedAt.slice(0, 10)}</span>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button onClick={() => handleViewDetails(s.id)}
                  className="px-3 py-1.5 text-xs font-medium text-[#a09d96] bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] rounded-lg transition-colors">Details</button>
                <button onClick={() => handleContinue(s.id, (s as any).permission || 'view')}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#C15F3C] hover:bg-[#A84E2F] rounded-lg transition-colors">Continue</button>
                <select
                  value={(s as any).permission || 'view'}
                  onChange={e => handleChangePermission(s.id, e.target.value)}
                  className="px-3 py-1.5 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-lg text-xs text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors"
                >
                  <option value="view">View</option>
                  <option value="continue">Continue</option>
                  <option value="edit">Edit</option>
                </select>
                <button onClick={() => handleDelete(s.id)}
                  className="px-3 py-1.5 text-xs font-medium text-red-400/60 hover:text-red-400 bg-transparent border border-red-800/30 hover:bg-red-900/20 rounded-lg transition-colors">Delete</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
