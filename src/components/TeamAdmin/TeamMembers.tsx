import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface TeamMember {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  joined_at: string;
  last_active: string | null;
}

export function TeamMembers() {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const data = await invoke<TeamMember[]>('list_team_members');
      setMembers(data);
    } catch { /* empty */ } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const handleInvite = async () => {
    if (!inviteEmail.trim()) return;
    try {
      await invoke('invite_team_member', { email: inviteEmail.trim() });
      setInviteEmail('');
      setShowInvite(false);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleRevoke = async (id: string) => {
    try {
      await invoke('revoke_team_member', { memberId: id });
      await load();
    } catch (e) { console.error(e); }
  };

  const activeCount = members.filter(m => m.status === 'active').length;
  const invitedCount = members.filter(m => m.status === 'invited').length;

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Team Members</h2>
          <p className="text-sm text-[#a09d96] mt-1">{activeCount} active · {invitedCount} pending · {members.length} total</p>
        </div>
        <button onClick={() => setShowInvite(true)} className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" /></svg>
          Invite Member
        </button>
      </div>

      {showInvite && (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
          <div className="flex gap-3">
            <input type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)}
              placeholder="colleague@company.com"
              className="flex-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleInvite()} autoFocus />
            <button onClick={handleInvite} disabled={!inviteEmail.trim()}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Send Invite</button>
            <button onClick={() => { setShowInvite(false); setInviteEmail(''); }}
              className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">Loading...</p></div>
        ) : members.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">No team members yet. Invite someone to get started.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(250,249,245,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Member</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Role</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Status</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(250,249,245,0.05)]">
              {members.map(m => (
                <tr key={m.id} className="hover:bg-[rgba(250,249,245,0.03)] transition-colors">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-[#252320] border border-[rgba(250,249,245,0.07)] flex items-center justify-center">
                        <span className="text-xs font-medium text-[#a09d96]">{m.name.charAt(0).toUpperCase()}</span>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-[#e8e4dc]">{m.name}</p>
                        <p className="text-[11px] text-[#6c6a64]">{m.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                      m.role === 'admin' ? 'bg-amber-900/20 text-amber-400 border border-amber-800/30' : 'bg-gray-800/30 text-gray-400 border border-gray-700/30'
                    }`}>{m.role}</span>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`inline-flex items-center gap-1.5 text-xs ${
                      m.status === 'active' ? 'text-emerald-400' : m.status === 'invited' ? 'text-amber-400' : 'text-red-400'
                    }`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${
                        m.status === 'active' ? 'bg-emerald-500' : m.status === 'invited' ? 'bg-amber-500' : 'bg-red-500'
                      }`} />
                      {m.status}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right">
                    {m.status !== 'revoked' && m.role !== 'admin' && (
                      <button onClick={() => handleRevoke(m.id)} className="text-[11px] text-red-400/60 hover:text-red-400 transition-colors">Revoke</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
