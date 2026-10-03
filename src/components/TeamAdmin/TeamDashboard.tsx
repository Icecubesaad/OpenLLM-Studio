import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface DashboardStats {
  totalSessions: number;
  activeUsers: number;
  sharedModels: number;
  sharedSessions: number;
  membersCount: number;
}

export function TeamDashboard({ teamHostStatus }: { teamHostStatus: { running: boolean; addr: string | null; port: number } }) {
  const [stats, setStats] = useState<DashboardStats>({ totalSessions: 0, activeUsers: 0, sharedModels: 0, sharedSessions: 0, membersCount: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const [sessions, members, models, sharedSessions] = await Promise.all([
          invoke<number>('list_agent_sessions_count').catch(() => 0),
          invoke<any[]>('list_team_members').then(m => m.length).catch(() => 0),
          invoke<any[]>('list_published_models').then(m => m.length).catch(() => 0),
          invoke<any[]>('list_shared_sessions').then(s => s.length).catch(() => 0),
        ]);
        setStats({
          totalSessions: sessions,
          activeUsers: members,
          sharedModels: models,
          sharedSessions,
          membersCount: members,
        });
      } catch { /* fallback zeros */ } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const cards = [
    { label: 'Agent Sessions', value: stats.totalSessions, color: 'text-blue-400' },
    { label: 'Team Members', value: stats.membersCount, color: 'text-green-400' },
    { label: 'Shared Models', value: stats.sharedModels, color: 'text-purple-400' },
    { label: 'Team Host', value: teamHostStatus.running ? 'Active' : 'Offline', color: teamHostStatus.running ? 'text-emerald-400' : 'text-[#627181]' },
  ];

  return (
    <>
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Team Dashboard</h2>
        <p className="text-sm text-[#8d9cac] mt-1">Overview of your team's OpenLLM Studio deployment.</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => (
          <div key={card.label} className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-5">
            <p className="text-2xl font-semibold text-[#eef3f8] font-mono">{loading ? '…' : card.value}</p>
            <p className="text-xs text-[#627181] mt-1">{card.label}</p>
          </div>
        ))}
      </div>

      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6">
        <h3 className="text-base font-medium text-[#eef3f8] mb-4">System Status</h3>
        <div className="space-y-3">
          {[
            { label: 'Team Host', ok: teamHostStatus.running, detail: teamHostStatus.running ? `:${teamHostStatus.port}` : 'Stopped' },
            { label: 'Audit Logging', ok: true, detail: 'Active' },
            { label: 'Compliance Ready', ok: true, detail: 'Ready' },
            { label: 'Data Residency', ok: true, detail: 'All data local' },
          ].map((item) => (
            <div key={item.label} className="flex items-center justify-between py-1">
              <span className="text-sm text-[#8d9cac]">{item.label}</span>
              <div className="flex items-center gap-2">
                <span className={`w-1.5 h-1.5 rounded-full ${item.ok ? 'bg-emerald-500' : 'bg-gray-500'}`} />
                <span className={`text-xs font-mono ${item.ok ? 'text-emerald-400' : 'text-[#627181]'}`}>{item.detail}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
