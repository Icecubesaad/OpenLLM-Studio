import { useState, useEffect } from 'react';
import {
  listTeamSeats,
  inviteTeamSeat,
  revokeTeamSeat,
  transferTeamSeat,
  activateTeamSeat,
  getSeatInfo,
  type Seat,
  type SeatInfo,
} from '../../lib/tauri';

export function TeamMembers() {
  const [seats, setSeats] = useState<Seat[]>([]);
  const [seatInfo, setSeatInfo] = useState<SeatInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [transferToken, setTransferToken] = useState<string | null>(null);
  const [transferName, setTransferName] = useState('');
  const [transferEmail, setTransferEmail] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const [seatsData, info] = await Promise.all([
        listTeamSeats().catch(() => [] as Seat[]),
        getSeatInfo().catch(() => null),
      ]);
      setSeats(seatsData);
      setSeatInfo(info);
    } catch { /* empty */ } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const handleInvite = async () => {
    if (!inviteName.trim()) return;
    try {
      await inviteTeamSeat(inviteName.trim(), inviteEmail.trim() || null);
      setInviteName('');
      setInviteEmail('');
      setShowInvite(false);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleRevoke = async (token: string) => {
    try {
      await revokeTeamSeat(token);
      await load();
    } catch (e) { console.error(e); }
  };

  const handleTransfer = async () => {
    if (!transferToken || !transferName.trim()) return;
    try {
      await transferTeamSeat(transferToken, transferName.trim(), transferEmail.trim() || null);
      setTransferToken(null);
      setTransferName('');
      setTransferEmail('');
      await load();
    } catch (e) { console.error(e); }
  };

  const handleActivate = async (token: string) => {
    try {
      await activateTeamSeat(token);
      await load();
    } catch (e) { console.error(e); }
  };

  const activeCount = seats.filter(s => s.status === 'active').length;
  const invitedCount = seats.filter(s => s.status === 'invited').length;

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Team Members</h2>
          <p className="text-sm text-[#a09d96] mt-1">
            {activeCount} active · {invitedCount} pending · {seats.length} total
            {seatInfo && ` · ${seatInfo.available} of ${seatInfo.seatLimit} seats available`}
          </p>
        </div>
        <button onClick={() => setShowInvite(true)} className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors flex items-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" /></svg>
          Invite Seat
        </button>
      </div>

      {showInvite && (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
          <div className="flex gap-3">
            <input type="text" value={inviteName} onChange={e => setInviteName(e.target.value)}
              placeholder="Seat name (e.g. Alice)"
              className="flex-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleInvite()} autoFocus />
            <input type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)}
              placeholder="colleague@company.com (optional)"
              className="flex-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleInvite()} />
            <button onClick={handleInvite} disabled={!inviteName.trim()}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Send Invite</button>
            <button onClick={() => { setShowInvite(false); setInviteName(''); setInviteEmail(''); }}
              className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      {transferToken && (
        <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
          <p className="text-xs text-[#a09d96]">Transfer revoked seat to a new member</p>
          <div className="flex gap-3">
            <input type="text" value={transferName} onChange={e => setTransferName(e.target.value)}
              placeholder="New seat name"
              className="flex-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleTransfer()} autoFocus />
            <input type="email" value={transferEmail} onChange={e => setTransferEmail(e.target.value)}
              placeholder="Email (optional)"
              className="flex-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors"
              onKeyDown={e => e.key === 'Enter' && handleTransfer()} />
            <button onClick={handleTransfer} disabled={!transferName.trim()}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">Transfer</button>
            <button onClick={() => { setTransferToken(null); setTransferName(''); setTransferEmail(''); }}
              className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors">Cancel</button>
          </div>
        </div>
      )}

      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">Loading...</p></div>
        ) : seats.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">No team seats yet. Invite someone to get started.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(250,249,245,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Seat</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Token</th>
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Status</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(250,249,245,0.05)]">
              {seats.map(s => (
                <tr key={s.token} className="hover:bg-[rgba(250,249,245,0.03)] transition-colors">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-[#252320] border border-[rgba(250,249,245,0.07)] flex items-center justify-center">
                        <span className="text-xs font-medium text-[#a09d96]">{s.seatName.charAt(0).toUpperCase()}</span>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-[#e8e4dc]">{s.seatName}</p>
                        <p className="text-[11px] text-[#6c6a64]">{s.email || 'No email'}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3">
                    <span className="text-[11px] font-mono text-[#a09d96]">{s.token.slice(0, 8)}…</span>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`inline-flex items-center gap-1.5 text-xs ${
                      s.status === 'active' ? 'text-emerald-400' : s.status === 'invited' ? 'text-amber-400' : 'text-red-400'
                    }`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${
                        s.status === 'active' ? 'bg-emerald-500' : s.status === 'invited' ? 'bg-amber-500' : 'bg-red-500'
                      }`} />
                      {s.status}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right space-x-3">
                    {s.status !== 'revoked' && s.status !== 'transferred' && (
                      <button onClick={() => handleRevoke(s.token)} className="text-[11px] text-red-400/60 hover:text-red-400 transition-colors">Revoke</button>
                    )}
                    {s.status === 'invited' && (
                      <button onClick={() => handleActivate(s.token)} className="text-[11px] text-emerald-400/60 hover:text-emerald-400 transition-colors">Activate</button>
                    )}
                    {s.status === 'revoked' && (
                      <button onClick={() => setTransferToken(s.token)} className="text-[11px] text-amber-400/60 hover:text-amber-400 transition-colors">Transfer</button>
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
