import { useState, useEffect } from 'react';
import {
  listTeamMembers,
  inviteTeamMember,
  revokeSeat,
  updateMemberRole,
} from '../../lib/tauri';
import type { TeamMember, TeamRole, InviteMemberRequest, UpdateRoleRequest } from '../../lib/types';

const ROLES: TeamRole[] = ['admin', 'member', 'viewer'];

// role admin viewer member badge colors
const ROLE_COLORS: Record<TeamRole, string> = {
  admin: 'text-amber-400 bg-amber-400/10 border-amber-400/20',
  member: 'text-emerald-400 bg-emerald-400/10 border-emerald-400/20',
  viewer: 'text-blue-400 bg-blue-400/10 border-blue-400/20',
};

export function TeamMembers() {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamRole>('member');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listTeamMembers();
      setMembers(data);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleInvite = async () => {
    if (!inviteEmail.trim()) return;
    try {
      const request: InviteMemberRequest = {
        email: inviteEmail.trim(),
        name: inviteName.trim() || undefined,
        role: inviteRole,
      };
      await inviteTeamMember(request);
      setInviteName('');
      setInviteEmail('');
      setInviteRole('member');
      setShowInvite(false);
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRevoke = async (memberId: string) => {
    if (!confirm('Revoke this seat? This cannot be undone.')) return;
    try {
      await revokeSeat(memberId);
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRoleChange = async (memberId: string, role: TeamRole) => {
    try {
      const request: UpdateRoleRequest = { member_id: memberId, role };
      await updateMemberRole(request);
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const activeCount = members.filter(m => m.status === 'active').length;
  const invitedCount = members.filter(m => m.status === 'invited').length;

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Team Members</h2>
          <p className="text-sm text-[#8d9cac] mt-1">
            {activeCount} active · {invitedCount} pending · {members.length} total
          </p>
        </div>
        <button onClick={() => setShowInvite(true)} className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" /></svg>
          Invite Member
        </button>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-4 text-sm text-red-400">
          {error}
        </div>
      )}

      {showInvite && (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
          <div className="flex gap-3 flex-wrap">
            <input type="text" value={inviteName} onChange={e => setInviteName(e.target.value)}
              placeholder="Name (e.g. Alice)"
              className="flex-1 min-w-[140px] px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleInvite()} autoFocus />
            <input type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)}
              placeholder="colleague@company.com"
              className="flex-1 min-w-[180px] px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleInvite()} />
            <select value={inviteRole} onChange={e => setInviteRole(e.target.value as TeamRole)}
              className="px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d]">
              {ROLES.map(r => <option key={r} value={r} className="bg-[#101820]">{r}</option>)}
            </select>
            <button onClick={handleInvite} disabled={!inviteEmail.trim()}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Send Invite</button>
            <button onClick={() => { setShowInvite(false); setInviteName(''); setInviteEmail(''); setInviteRole('member'); }}
              className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">Loading...</p></div>
        ) : members.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">No team members yet. Invite someone to get started.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Member</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Role</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Status</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.05)]">
              {members.map(m => (
                <tr key={m.id} className="hover:bg-[rgba(214,228,243,0.03)] transition-colors">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-[#1c2733] border border-[rgba(214,228,243,0.07)] flex items-center justify-center">
                        <span className="text-xs font-medium text-[#8d9cac]">{m.name.charAt(0).toUpperCase()}</span>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-[#d6dfe9]">{m.name}</p>
                        <p className="text-[11px] text-[#627181]">{m.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3">
                    <select
                      value={m.role}
                      aria-label={`role ${m.role}`}
                      onChange={e => handleRoleChange(m.id, e.target.value as TeamRole)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border bg-transparent focus:outline-none ${ROLE_COLORS[m.role]}`}
                    >
                      {ROLES.map(r => <option key={r} value={r} className="bg-[#101820] text-[#d6dfe9]">{r}</option>)}
                    </select>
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
                    <button onClick={() => handleRevoke(m.id)} className="text-[11px] text-red-400/60 hover:text-red-400 transition-colors">Revoke</button>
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
